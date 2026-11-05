const mongoose = require('mongoose')
const Notification = require('../models/Notification')
const VehicleBooking = require('../models/VehicleBooking')
const VehicleRouteAvailability = require('../models/VehicleRouteAvailability')
const VehicleRouteAssignment = require('../models/VehicleRouteAssignment')
const TransporterMessage = require('../models/TransporterMessage')
// const VehicleBookingAudit = require('../models/VehicleBookingAudit');
const Vehicle = require('../models/Vehicle')
const Transporter = require('../models/Transporter')
const { createTripFromBooking } = require('../services/bookingToTrip.service')
const { getIO, isTransporterOnline } = require('../services/socket.service')
const {
  VehicleBookingAudit,
  BOOKING_AUDIT_ACTIONS
} = require('../models/VehicleBookingAudit')
const {
  VehiclePostActivity,
  POST_ACTIVITY_ACTIONS
} = require('../models/VehiclePostActivity')
const { getTransporterActorId } = require('../utils/transporterActor')
const { buildChatMessageSocketPayload } = require('../utils/marketplaceChatPayload')
const {
  buildMarketplaceMessageNotificationFields
} = require('../utils/marketplaceNotification')
const { liveAssignmentFilter } = require('../utils/liveVehicleAssignment')
const { resolveRouteDirectionRate } = require('../utils/vehiclePostRoutes.util')
const {
  MARKETPLACE_BOOKING_LIST_TTL,
  MARKETPLACE_BOOKING_STATS_TTL,
  bookingListKey,
  bookingStatsKey,
  conversationListKey,
  routeConversationListKey,
  getMarketplaceCache,
  setMarketplaceCache,
  invalidateMarketplaceCaches,
  invalidateMarketplaceBookingCaches,
  invalidateMarketplaceConversationCaches,
  MARKETPLACE_CONVERSATION_LIST_TTL,
  MARKETPLACE_ROUTE_CONVERSATION_TTL
} = require('../utils/marketplaceCache')

const invalidateBookingReadCaches = booking =>
  Promise.all([
    invalidateMarketplaceBookingCaches(booking?.buyerId, booking?.sellerId),
    typeof invalidateMarketplaceConversationCaches === 'function'
      ? invalidateMarketplaceConversationCaches(booking?.buyerId, booking?.sellerId)
      : Promise.resolve(false)
  ])

function geoFieldToLabel(v) {
  if (v == null) return null
  if (typeof v === 'string') return v
  if (typeof v === 'object') {
    if (v.formattedAddress) return String(v.formattedAddress)
    if (v.address) return String(v.address)
    if (Array.isArray(v.coordinates) && v.coordinates.length >= 2) {
      return `${v.coordinates[1]}, ${v.coordinates[0]}`
    }
  }
  return null
}

const objectIdString = value => {
  const id = value && typeof value === 'object' ? value._id || value.id : value
  return id == null ? null : id.toString()
}

const routeStatusMatches = (status, filter) => {
  if (!filter || String(filter).toLowerCase() === 'all') return true
  const normalized = String(filter).toUpperCase()
  if (normalized === 'BOOKING') return ['DRAFT', 'REQUESTED', 'CONFIRMED'].includes(status)
  if (normalized === 'COMPLETED') return status === 'COMPLETED'
  if (normalized === 'NEGOTIATING') return status === 'NEGOTIATING'
  return status === normalized
}

// This is deliberately a list-update event, never a chat-room event.  Actual
// messages continue to be emitted only to chat:<bookingId>.
async function emitConversationListUpdate(io, { bookingId, senderId, receiverId, message }) {
  const routeUnreadCount = await TransporterMessage.countDocuments({
    bookingId,
    receiverId,
    status: { $ne: 'READ' }
  })
  io.to(`transporter:${receiverId}`).emit('marketplace:conversation:updated', {
    transporterId: senderId.toString(),
    bookingId: bookingId.toString(),
    lastMessage: message,
    routeUnreadCount,
    refresh: true
  })
  io.to(`transporter:${senderId}`).emit('marketplace:conversation:updated', {
    transporterId: receiverId.toString(),
    bookingId: bookingId.toString(),
    lastMessage: message,
    routeUnreadCount: 0,
    refresh: true
  })
}

function forwardControllerError(next, error) {
  if (typeof next === 'function') {
    return next(error)
  }

  throw error
}

/**
 * Release the marketplace assignment when a booking ends without confirmation.
 * Slot capacity is only consumed on confirmed bookings, so we do not adjust
 * slotsLeft here.
 */
async function releaseBookingAssignmentResources(booking) {
  const assignmentId = booking.assignmentId
  if (!assignmentId) return

  await VehicleRouteAssignment.findByIdAndUpdate(assignmentId, {
    $set: { isReleased: true }
  })
  await invalidateMarketplaceCaches(booking.postId)
}

async function consumeConfirmedBookingSlot(postId, session) {
  const post = await VehicleRouteAvailability.findOneAndUpdate(
    {
      _id: postId,
      status: { $in: ['active', 'fulfilled'] },
      slotsLeft: { $gt: 0 }
    },
    { $inc: { slotsLeft: -1 } },
    { new: true, session }
  )

  if (!post) {
    throw new Error('No slots available on this post')
  }

  return post
}

async function markPostFulfilledIfInventoryExhausted(postId, session) {
  let postQuery = VehicleRouteAvailability.findById(postId)
  if (session && typeof postQuery.session === 'function') {
    postQuery = postQuery.session(session)
  }
  const post = await postQuery
  if (!post) return null

  if (post.slotsLeft === 0) {
    if (post.status !== 'fulfilled') {
      post.status = 'fulfilled'
      await post.save(session ? { session } : undefined)
      // 🧾 Activity: listing fully booked (system-driven by a confirmed booking)
      await VehiclePostActivity.logAction({
        postId: post._id,
        action: POST_ACTIVITY_ACTIONS.FULFILLED,
        performedBy: null,
        source: 'SYSTEM',
        notes: 'Listing fully booked'
      })
    }
  } else if (post.slotsLeft > 0 && post.status === 'fulfilled') {
    post.status = 'active'
    await post.save(session ? { session } : undefined)
  }

  return post
}

/**
 * Create a booking request
 * POST /api/vehicle-bookings
 */
const createBooking = async (req, res, next) => {
  try {
    const buyerId = getTransporterActorId(req.user)
    if (!buyerId) {
      return res.status(403).json({
        success: false,
        message: 'Only transporter accounts can create bookings'
      })
    }

    const { postId, assignmentId } = req.body

    if (!postId || !assignmentId) {
      return res.status(400).json({
        success: false,
        message: 'postId and assignmentId are required'
      })
    }

    // Route + direction the buyer chose (per-route directional pricing).
    const rawDirection = String(req.body.direction || 'EXPORT').toUpperCase()
    const direction = rawDirection === 'IMPORT' ? 'IMPORT' : 'EXPORT'
    let routeIndex =
      req.body.routeIndex === undefined || req.body.routeIndex === null
        ? -1
        : Number(req.body.routeIndex)
    if (!Number.isInteger(routeIndex)) routeIndex = -1

    // Get post details
    const post = await VehicleRouteAvailability.findById(postId).populate(
      'transporterId',
      'name mobile company'
    )
    if (!post) {
      return res.status(404).json({ success: false, message: 'Post not found' })
    }

    if (post.status !== 'active') {
      return res
        .status(400)
        .json({ success: false, message: 'Post is not active' })
    }

    // Get assignment (vehicle) details
    const assignment = await VehicleRouteAssignment.findById(assignmentId)
      .populate('vehicleId', 'vehicleNumber vehicleType trailerType')
    if (!assignment || assignment.isReleased === true) {
      return res
        .status(404)
        .json({ success: false, message: 'Vehicle assignment not found' })
    }

    if (assignment.postId.toString() !== postId) {
      return res.status(400).json({
        success: false,
        message: 'Assignment does not belong to this post'
      })
    }

    // buyerId/sellerId are always Transporter document ids (actor scope matches getTransporterActorId).
    const sellerId = assignment.transporterId

    // Buyer cannot book their own vehicle
    if (buyerId.toString() === sellerId.toString()) {
      return res
        .status(400)
        .json({ success: false, message: 'You cannot book your own vehicle' })
    }

    const existingBooking = await VehicleBooking.findOne({
      postId,
      buyerId,
      status: { $in: ['DRAFT', 'REQUESTED', 'NEGOTIATING', 'CONFIRMED'] }
    })

    if (existingBooking) {
      if (
        existingBooking.status === 'DRAFT' &&
        existingBooking.assignmentId.toString() === assignmentId.toString()
      ) {
        const populatedBooking = await VehicleBooking.findById(existingBooking._id)
          .populate('buyerId', 'name mobile company')
          .populate('sellerId', 'name mobile company')
          .populate('vehicleId', 'vehicleNumber vehicleType trailerType')
          .lean()
        return res.status(200).json({
          success: true,
          message: 'Booking inquiry already exists',
          data: { booking: populatedBooking }
        })
      }
      return res.status(400).json({
        success: false,
        message: 'You already have an active booking for this post'
      })
    }

    // Validate the chosen route index against the post's routes.
    const postRoutes = Array.isArray(post.routes) ? post.routes : []
    if (routeIndex >= 0 && routeIndex >= postRoutes.length) {
      return res.status(400).json({
        success: false,
        message: 'Invalid routeIndex for this post'
      })
    }
    if (routeIndex < 0 && postRoutes.length > 0 && !post.acceptsOtherDestinations) {
      // Post has explicit routes but does not accept other destinations; require a route pick.
      routeIndex = 0
    }

    // Resolve the listed price for the chosen route + direction. When the post
    // has no routes (legacy), fall back to the assignment price. null => negotiable.
    let estimatedPrice
    if (postRoutes.length > 0 && routeIndex >= 0) {
      estimatedPrice = resolveRouteDirectionRate(post, routeIndex, direction)
    } else {
      estimatedPrice =
        assignment.price === undefined ? null : assignment.price
    }

    // Create booking in DRAFT status (inquiry mode - not yet submitted to seller)
    const booking = await VehicleBooking.create({
      postId,
      assignmentId,
      vehicleId: assignment.vehicleId,
      buyerId,
      sellerId,
      direction,
      routeIndex,
      estimatedPrice,
      status: 'DRAFT'
    })
    await invalidateBookingReadCaches(booking)

    // Create audit log
    await VehicleBookingAudit.logAction({
      bookingId: booking._id,
      action: BOOKING_AUDIT_ACTIONS.INQUIRY_CREATED,
      performedBy: buyerId,
      details: {
        postId,
        assignmentId,
        estimatedPrice: assignment.price
      },
      notes: 'Booking created in DRAFT (inquiry mode)'
    })

    // Populate for response
    const populatedBooking = await VehicleBooking.findById(booking._id)
      .populate('buyerId', 'name mobile company')
      .populate('sellerId', 'name mobile company')
      .populate('vehicleId', 'vehicleNumber vehicleType trailerType')
      .lean()

    // NOTE: NO socket event to seller yet - booking is in DRAFT status
    // Socket event will be sent only when booking is formally submitted (REQUESTED status)

    return res.status(201).json({
      success: true,
      message:
        'Booking inquiry created. Please negotiate price before submitting booking request.',
      data: {
        booking: populatedBooking,
        nextStep:
          'Use POST /api/messages to send price inquiry, then PUT /api/vehicle-bookings/:id/submit to formalize booking request after negotiation'
      }
    })
  } catch (error) {
    return forwardControllerError(next, error)
  }
}

/**
 * Get single booking by ID
 * GET /api/vehicle-bookings/:id
 */
const getBooking = async (req, res, next) => {
  try {
    const { id } = req.params
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(404).json({
        success: false,
        message: 'Booking not found'
      })
    }

    const userId = getTransporterActorId(req.user)
    if (!userId) {
      return res.status(403).json({
        success: false,
        message: 'Only transporter accounts can view bookings'
      })
    }

    const booking = await VehicleBooking.findById(id)
      .populate('buyerId', 'name mobile company')
      .populate('sellerId', 'name mobile company')
      .populate('vehicleId', 'vehicleNumber vehicleType trailerType')
      .populate('postId', 'origin destination availableFrom availableTo')
      .populate('tripId', 'status closedAt closedReason')
      .lean()

    if (!booking) {
      return res
        .status(404)
        .json({ success: false, message: 'Booking not found' })
    }

    // Check access: only buyer or seller can view
    const isBuyer = booking.buyerId._id.toString() === userId
    const isSeller = booking.sellerId._id.toString() === userId

    if (!isBuyer && !isSeller) {
      return res.status(403).json({
        success: false,
        message: 'You do not have access to this booking'
      })
    }

    await TransporterMessage.updateMany(
      {
        bookingId: id,
        receiverId: userId,
        status: { $ne: 'READ' }
      },
      {
        status: 'READ',
        readAt: new Date()
      }
    )
    await invalidateBookingReadCaches(booking)

    const messages = await TransporterMessage.find({ bookingId: id })
      .populate('senderId', 'name mobile')
      .sort({ createdAt: 1 })
      .lean()

    return res.status(200).json({
      success: true,
      data: {
        booking,
        messages,
        unreadCount: 0
      }
    })
  } catch (error) {
    return forwardControllerError(next, error)
  }
}

/**
 * Get my bookings (as buyer or seller)
 * GET /api/vehicle-bookings/my-bookings
 */
const getMyBookings = async (req, res, next) => {
  try {
    const userId = getTransporterActorId(req.user)
    if (!userId) {
      return res.status(403).json({
        success: false,
        message: 'Only transporter accounts can list bookings'
      })
    }

    const { status, role } = req.query // role: 'buyer' or 'seller'
    const cacheKey = bookingListKey(userId, { status, role })
    const cachedResponse = await getMarketplaceCache(cacheKey)
    if (cachedResponse) return res.status(200).json(cachedResponse)

    const query = {}

    // Filter by role
    if (role === 'buyer') {
      query.buyerId = userId
    } else if (role === 'seller') {
      query.sellerId = userId
    } else {
      // Both roles
      query.$or = [{ buyerId: userId }, { sellerId: userId }]
    }

    // Filter by status if provided
    if (status) {
      query.status = status
    }

    const bookings = await VehicleBooking.find(query)
      .populate('buyerId', 'name mobile company')
      .populate('sellerId', 'name mobile company')
      .populate('vehicleId', 'vehicleNumber vehicleType')
      .sort({ createdAt: -1 })
      .lean()

    // Get unread message counts
    const bookingIds = bookings.map(b => b._id)
    const unreadCounts = await TransporterMessage.aggregate([
      {
        $match: {
          bookingId: { $in: bookingIds },
          receiverId: new mongoose.Types.ObjectId(userId),
          status: { $ne: 'READ' }
        }
      },
      {
        $group: {
          _id: '$bookingId',
          count: { $sum: 1 }
        }
      }
    ])

    const unreadMap = unreadCounts.reduce((acc, item) => {
      acc[item._id.toString()] = item.count
      return acc
    }, {})

    const results = bookings.map(b => ({
      ...b,
      unreadMessageCount: unreadMap[b._id.toString()] || 0
    }))

    const response = {
      success: true,
      message: 'Bookings retrieved successfully',
      data: {
        bookings: results,
        total: results.length
      }
    }
    await setMarketplaceCache(cacheKey, response, MARKETPLACE_BOOKING_LIST_TTL)
    return res.status(200).json(response)
  } catch (error) {
    return forwardControllerError(next, error)
  }
}

/**
 * Propose price offer (optional negotiation)
 * PUT /api/vehicle-bookings/:id/propose-price
 */
const proposePriceOffer = async (req, res, next) => {
  try {
    const { id } = req.params
    const userId = getTransporterActorId(req.user)
    if (!userId) {
      return res.status(403).json({
        success: false,
        message: 'Only transporter accounts can propose prices'
      })
    }
    const { proposedPrice, message: messageText } = req.body

    if (!proposedPrice || proposedPrice <= 0) {
      return res
        .status(400)
        .json({ success: false, message: 'Valid proposedPrice is required' })
    }

    const booking = await VehicleBooking.findById(id)
    if (!booking) {
      return res
        .status(404)
        .json({ success: false, message: 'Booking not found' })
    }

    // Only buyer or seller can propose
    const isBuyer = booking.buyerId.toString() === userId
    const isSeller = booking.sellerId.toString() === userId

    if (!isBuyer && !isSeller) {
      return res.status(403).json({
        success: false,
        message: 'You do not have access to this booking'
      })
    }

    // Can propose if DRAFT (buyer proposes initial price), REQUESTED (after submission), or NEGOTIATING
    if (!['DRAFT', 'REQUESTED', 'NEGOTIATING'].includes(booking.status)) {
      return res.status(400).json({
        success: false,
        message: `Cannot propose price for booking in ${booking.status} status`
      })
    }

    // Update booking
    booking.lastPriceProposal = {
      proposedBy: userId,
      proposedPrice,
      proposedAt: new Date()
    }
    booking.proposalAcknowledgedBy = null
    booking.proposalAcknowledgedAt = null
    booking.negotiationRound = (booking.negotiationRound || 0) + 1
    booking.status = 'NEGOTIATING'

    await booking.save()
    await invalidateBookingReadCaches(booking)

    // Create message for price proposal
    const msgContent = messageText || `Proposed price: ₹${proposedPrice}`
    const message = await TransporterMessage.create({
      bookingId: id,
      senderId: userId,
      receiverId: isBuyer ? booking.sellerId : booking.buyerId,
      messageType: 'PRICE_PROPOSAL',
      content: msgContent,
      proposedPrice
    })
    await invalidateBookingReadCaches(booking)

    // Create audit log
    await VehicleBookingAudit.logAction({
      bookingId: id,
      action: BOOKING_AUDIT_ACTIONS.PRICE_PROPOSED,
      performedBy: userId,
      details: {
        proposedPrice,
        negotiationRound: booking.negotiationRound
      }
    })

    // Populate for response
    const populatedBooking = await VehicleBooking.findById(id)
      .populate('buyerId', 'name mobile company')
      .populate('sellerId', 'name mobile company')
      .populate('vehicleId', 'vehicleNumber vehicleType')
      .lean()

    try {
      const io = getIO()
      const recipientId = isBuyer ? booking.sellerId : booking.buyerId
      const populatedMsg = await TransporterMessage.findById(message._id)
        .populate('senderId', 'name mobile company')
        .populate('receiverId', 'name mobile')
        .lean()
      const chatPayload = buildChatMessageSocketPayload(
        id,
        populatedMsg,
        userId
      )
      io.to(`chat:${id}`).emit('chat:message:new', chatPayload)
      io.to(`transporter:${recipientId}`).emit('chat:message:new', chatPayload)
      io.to(`transporter:${recipientId}`).emit('message:new', chatPayload)
      await emitConversationListUpdate(io, {
        bookingId: id,
        senderId: userId,
        receiverId: recipientId,
        message: populatedMsg
      })
      io.to(`transporter:${recipientId}`).emit('booking:price-proposed', {
        booking: populatedBooking,
        message: populatedMsg
      })

      try {
        const notif = buildMarketplaceMessageNotificationFields({
          bookingId: id,
          populatedMessageLean: populatedMsg
        })
        await Notification.create({
          userId: recipientId,
          userType: 'TRANSPORTER',
          type: 'MARKETPLACE_MESSAGE',
          title: notif.title,
          message: notif.message,
          data: notif.data
        })
      } catch (notifyErr) {
        console.warn(
          'Marketplace notification skipped:',
          notifyErr.message || notifyErr
        )
      }
    } catch (err) {
      console.warn(
        'Socket emit failed (booking:price-proposed):',
        err.message || err
      )
    }

    return res.status(200).json({
      success: true,
      message: 'Price proposal sent successfully',
      data: { booking: populatedBooking, message }
    })
  } catch (error) {
    return forwardControllerError(next, error)
  }
}

/**
 * Receiver accepts the latest numeric proposal (required before seller can confirm if seller made the last offer).
 * PUT /api/vehicle-bookings/:id/accept-proposal
 */
const acceptProposal = async (req, res, next) => {
  try {
    const { id } = req.params
    const userId = getTransporterActorId(req.user)
    if (!userId) {
      return res.status(403).json({
        success: false,
        message: 'Only transporter accounts can accept proposals'
      })
    }

    const booking = await VehicleBooking.findById(id)
    if (!booking) {
      return res.status(404).json({
        success: false,
        message: 'Booking not found'
      })
    }

    const isBuyer = booking.buyerId.toString() === userId
    const isSeller = booking.sellerId.toString() === userId
    if (!isBuyer && !isSeller) {
      return res.status(403).json({
        success: false,
        message: 'You do not have access to this booking'
      })
    }

    if (booking.proposalAcknowledgedBy?.toString() === userId) {
      const populatedBookingEarly = await VehicleBooking.findById(id)
        .populate('buyerId', 'name mobile company')
        .populate('sellerId', 'name mobile company')
        .populate('vehicleId', 'vehicleNumber vehicleType')
        .lean()
      return res.status(200).json({
        success: true,
        message: 'Price offer already accepted',
        data: { booking: populatedBookingEarly }
      })
    }

    if (!['REQUESTED', 'NEGOTIATING'].includes(booking.status)) {
      return res.status(400).json({
        success: false,
        message: `Cannot accept a proposal for booking in ${booking.status} status`
      })
    }

    const proposedBy = booking.lastPriceProposal?.proposedBy?.toString()
    const price = booking.lastPriceProposal?.proposedPrice
    if (!proposedBy || price == null) {
      return res.status(400).json({
        success: false,
        message: 'No pending price proposal to accept'
      })
    }
    if (proposedBy === userId) {
      return res.status(400).json({
        success: false,
        message: 'You cannot accept your own price proposal'
      })
    }

    booking.proposalAcknowledgedBy = userId
    booking.proposalAcknowledgedAt = new Date()
    await booking.save()
    await invalidateBookingReadCaches(booking)

    await VehicleBookingAudit.logAction({
      bookingId: id,
      action: BOOKING_AUDIT_ACTIONS.PRICE_ACCEPTED,
      performedBy: userId,
      details: { proposedPrice: price, proposedBy }
    })

    const receiverId = isBuyer ? booking.sellerId : booking.buyerId
    const systemContent = isSeller
      ? 'Offer accepted. The other party can confirm the booking to create the trip.'
      : 'Offer accepted. You can confirm the booking now to create the trip.'

    try {
      const sysMessage = await TransporterMessage.create({
        bookingId: id,
        senderId: userId,
        receiverId,
        messageType: 'SYSTEM',
        content: systemContent,
        proposedPrice: null,
        status: 'DELIVERED'
      })
      await invalidateBookingReadCaches(booking)
      const io = getIO()
      const populatedMsg = await TransporterMessage.findById(sysMessage._id)
        .populate('senderId', 'name mobile company')
        .populate('receiverId', 'name mobile')
        .lean()
      const chatPayload = buildChatMessageSocketPayload(id, populatedMsg, userId)
      io.to(`chat:${id}`).emit('chat:message:new', chatPayload)
      io.to(`transporter:${receiverId}`).emit('chat:message:new', chatPayload)
      io.to(`transporter:${receiverId}`).emit('message:new', chatPayload)
      await emitConversationListUpdate(io, {
        bookingId: id,
        senderId: userId,
        receiverId,
        message: populatedMsg
      })
      try {
        const notif = buildMarketplaceMessageNotificationFields({
          bookingId: id,
          populatedMessageLean: populatedMsg
        })
        await Notification.create({
          userId: receiverId,
          userType: 'TRANSPORTER',
          type: 'MARKETPLACE_MESSAGE',
          title: notif.title,
          message: notif.message,
          data: notif.data
        })
      } catch (notifErr) {
        console.warn('Marketplace accept notification skipped:', notifErr.message || notifErr)
      }
    } catch (chatErr) {
      console.warn('Offer-accepted chat message failed:', chatErr.message || chatErr)
    }

    const populatedBooking = await VehicleBooking.findById(id)
      .populate('buyerId', 'name mobile company')
      .populate('sellerId', 'name mobile company')
      .populate('vehicleId', 'vehicleNumber vehicleType')
      .lean()

    try {
      const io = getIO()
      const payload = { booking: populatedBooking }
      io.to(`chat:${id}`).emit('booking:price-accepted', payload)
      io.to(`transporter:${booking.buyerId}`).emit('booking:price-accepted', payload)
      io.to(`transporter:${booking.sellerId}`).emit('booking:price-accepted', payload)
    } catch (err) {
      console.warn(
        'Socket emit failed (booking:price-accepted):',
        err.message || err
      )
    }

    return res.status(200).json({
      success: true,
      message: 'Price offer accepted',
      data: { booking: populatedBooking }
    })
  } catch (error) {
    return forwardControllerError(next, error)
  }
}

/**
 * Receiver declines the latest proposal (non-terminal; clears pending offer).
 * PUT /api/vehicle-bookings/:id/decline-proposal
 */
const declineProposal = async (req, res, next) => {
  try {
    const { id } = req.params
    const userId = getTransporterActorId(req.user)
    if (!userId) {
      return res.status(403).json({
        success: false,
        message: 'Only transporter accounts can decline proposals'
      })
    }

    const booking = await VehicleBooking.findById(id)
    if (!booking) {
      return res.status(404).json({
        success: false,
        message: 'Booking not found'
      })
    }

    const isBuyer = booking.buyerId.toString() === userId
    const isSeller = booking.sellerId.toString() === userId
    if (!isBuyer && !isSeller) {
      return res.status(403).json({
        success: false,
        message: 'You do not have access to this booking'
      })
    }

    if (!['REQUESTED', 'NEGOTIATING'].includes(booking.status)) {
      return res.status(400).json({
        success: false,
        message: `Cannot decline a proposal for booking in ${booking.status} status`
      })
    }

    const proposedBy = booking.lastPriceProposal?.proposedBy?.toString()
    const price = booking.lastPriceProposal?.proposedPrice
    if (!proposedBy || price == null) {
      return res.status(400).json({
        success: false,
        message: 'No pending price proposal to decline'
      })
    }
    if (proposedBy === userId) {
      return res.status(400).json({
        success: false,
        message: 'You cannot decline your own price proposal'
      })
    }

    const receiverId =
      booking.buyerId.toString() === userId
        ? booking.sellerId
        : booking.buyerId

    booking.lastPriceProposal = {
      proposedBy: null,
      proposedPrice: null,
      proposedAt: null
    }
    booking.proposalAcknowledgedBy = null
    booking.proposalAcknowledgedAt = null
    await booking.save()
    await invalidateBookingReadCaches(booking)

    await TransporterMessage.create({
      bookingId: id,
      senderId: userId,
      receiverId,
      messageType: 'TEXT',
      content: 'Declined the latest price offer.',
      status: 'DELIVERED'
    })
    await invalidateBookingReadCaches(booking)

    await VehicleBookingAudit.logAction({
      bookingId: id,
      action: BOOKING_AUDIT_ACTIONS.STATUS_CHANGED,
      performedBy: userId,
      details: { event: 'PROPOSAL_DECLINED', previousPrice: price }
    })

    const populatedBooking = await VehicleBooking.findById(id)
      .populate('buyerId', 'name mobile company')
      .populate('sellerId', 'name mobile company')
      .populate('vehicleId', 'vehicleNumber vehicleType')
      .lean()

    return res.status(200).json({
      success: true,
      message: 'Offer declined',
      data: { booking: populatedBooking }
    })
  } catch (error) {
    return forwardControllerError(next, error)
  }
}

/**
 * Accept booking and finalize price
 * PUT /api/vehicle-bookings/:id/accept
 */
const acceptBooking = async (req, res, next) => {
  try {
    const { id } = req.params
    const userId = getTransporterActorId(req.user)
    if (!userId) {
      return res.status(403).json({
        success: false,
        message: 'Only transporter accounts can accept bookings'
      })
    }

    const booking = await VehicleBooking.findById(id)
    if (!booking) {
      return res.status(404).json({
        success: false,
        message: 'Booking not found'
      })
    }

    // 🔒 Only seller can accept
    if (booking.sellerId.toString() !== userId) {
      return res.status(403).json({
        success: false,
        message: 'Only the vehicle seller can accept this booking'
      })
    }

    const populateConfirmedBooking = () =>
      VehicleBooking.findById(id)
        .populate('buyerId', 'name mobile company')
        .populate('sellerId', 'name mobile company')
        .populate('vehicleId', 'vehicleNumber vehicleType')
        .lean()

    // Idempotent: already confirmed with a trip — do not create another.
    if (booking.status === 'CONFIRMED' && booking.tripId) {
      const populatedBookingEarly = await populateConfirmedBooking()
      return res.status(200).json({
        success: true,
        message: 'Booking already confirmed',
        data: { booking: populatedBookingEarly }
      })
    }

    // 🔒 Valid status check
    if (!['REQUESTED', 'NEGOTIATING'].includes(booking.status)) {
      return res.status(400).json({
        success: false,
        message: `Cannot accept booking in ${booking.status} status`
      })
    }

    const lastProposedBy = booking.lastPriceProposal?.proposedBy?.toString()
    if (lastProposedBy === booking.sellerId.toString()) {
      if (booking.proposalAcknowledgedBy?.toString() !== booking.buyerId.toString()) {
        return res.status(400).json({
          success: false,
          message:
            'The buyer must accept your latest price offer before you can confirm this booking.'
        })
      }
    }

    // 🔒 CHECK: vehicle still available (prevents double booking)
    // New confirmation flow: consume capacity only when the booking is formally
    // confirmed, not when a vehicle is merely attached to the post.
    const finalPrice =
      booking.lastPriceProposal?.proposedPrice || booking.estimatedPrice

    const session = await mongoose.startSession()
    session.startTransaction()

    let trip = null
    let populatedBooking = null
    let updatedPost = null

    try {
      let liveBooking = booking
      const liveQuery = VehicleBooking.findById(id)
      if (liveQuery && typeof liveQuery.session === 'function') {
        const locked = await liveQuery.session(session)
        if (locked) liveBooking = locked
      }

      if (liveBooking.status === 'CONFIRMED' && liveBooking.tripId) {
        populatedBooking = await populateConfirmedBooking()
        await session.abortTransaction()
        session.endSession()
        return res.status(200).json({
          success: true,
          message: 'Booking already confirmed',
          data: { booking: populatedBooking }
        })
      }

      const assignmentExists = await VehicleRouteAssignment.findOne({
        _id: booking.assignmentId,
        isReleased: { $ne: true }
      }).session(session)

      if (!assignmentExists) {
        throw new Error('Vehicle already booked by another user')
      }

      booking.agreedPrice = finalPrice
      booking.status = 'CONFIRMED'
      booking.acceptedAt = new Date()
      booking.confirmedAt = new Date()
      if (liveBooking.tripId && !booking.tripId) {
        booking.tripId = liveBooking.tripId
      }

      await consumeConfirmedBookingSlot(booking.postId, session)

      if (!booking.tripId) {
        trip = await createTripFromBooking(booking, { session })
      }

      await VehicleRouteAssignment.findByIdAndUpdate(
        booking.assignmentId,
        { $set: { isReleased: true } },
        { session }
      )

      updatedPost = await markPostFulfilledIfInventoryExhausted(
        booking.postId,
        session
      )

      await booking.save({ session })

      populatedBooking = await VehicleBooking.findById(id)
        .populate('buyerId', 'name mobile company')
        .populate('sellerId', 'name mobile company')
        .populate('vehicleId', 'vehicleNumber vehicleType')
        .lean()

      await session.commitTransaction()
    } catch (error) {
      await session.abortTransaction()
      session.endSession()
      throw error
    }

    session.endSession()
    await invalidateMarketplaceCaches(booking.postId)
    await invalidateBookingReadCaches(booking)

    try {
      await TransporterMessage.create({
        bookingId: id,
        senderId: userId,
        receiverId: booking.buyerId,
        messageType: 'ACCEPTED',
        content: `Booking accepted at ₹${finalPrice}`,
        proposedPrice: finalPrice
      })
      await invalidateBookingReadCaches(booking)
    } catch (e) {
      console.warn('TransporterMessage create failed (accept booking):', e.message || e)
    }

    try {
      await VehicleBookingAudit.logAction({
        bookingId: id,
        action: BOOKING_AUDIT_ACTIONS.CONFIRMED,
        performedBy: userId,
        details: {
          agreedPrice: finalPrice
        }
      })
    } catch (e) {
      console.warn('VehicleBookingAudit.logAction failed (accept booking):', e.message || e)
    }

    if (trip) {
      try {
        const io = getIO()
        const payload = { trip, bookingId: booking._id }
        io.to(`transporter:${booking.buyerId}`).emit(
          'trip:created:from-booking',
          payload
        )
        io.to(`transporter:${booking.sellerId}`).emit(
          'trip:created:from-booking',
          payload
        )
      } catch (err) {
        console.warn('Socket emit failed (trip:created:from-booking)')
      }
    }

    try {
      const io = getIO()

      io.to(`transporter:${booking.buyerId}`).emit('booking:confirmed', {
        booking: populatedBooking
      })

      io.to(`transporter:${booking.sellerId}`).emit('booking:confirmed', {
        booking: populatedBooking
      })

      if (updatedPost) {
        const liveCount = await VehicleRouteAssignment.countDocuments(
          liveAssignmentFilter({ postId: booking.postId })
        )
        io.emit('vehiclePost:updated', {
          post: {
            id: updatedPost._id,
            status: updatedPost.status,
            slotsLeft: updatedPost.slotsLeft,
            bookableInventoryCount: liveCount
          }
        })
      }
    } catch (err) {
      console.warn('Socket emit failed (booking:confirmed)')
    }

    return res.status(200).json({
      success: true,
      message: 'Booking confirmed successfully',
      data: { booking: populatedBooking }
    })
  } catch (error) {
    return forwardControllerError(next, error)
  }
}

/**
 * Reject booking
 * PUT /api/vehicle-bookings/:id/reject
 */
const rejectBooking = async (req, res, next) => {
  try {
    const { id } = req.params
    const userId = getTransporterActorId(req.user)
    if (!userId) {
      return res.status(403).json({
        success: false,
        message: 'Only transporter accounts can reject bookings'
      })
    }
    const { reason } = req.body

    const booking = await VehicleBooking.findById(id)
    if (!booking) {
      return res
        .status(404)
        .json({ success: false, message: 'Booking not found' })
    }

    // Only seller can reject
    if (booking.sellerId.toString() !== userId) {
      return res.status(403).json({
        success: false,
        message: 'Only the vehicle seller can reject this booking'
      })
    }

    // Can only reject if REQUESTED or NEGOTIATING
    if (!['REQUESTED', 'NEGOTIATING'].includes(booking.status)) {
      return res.status(400).json({
        success: false,
        message: `Cannot reject booking in ${booking.status} status`
      })
    }

    await releaseBookingAssignmentResources(booking)

    booking.status = 'REJECTED'
    booking.rejectedAt = new Date()
    booking.rejectReason = reason || 'No reason provided'

    await booking.save()
    await invalidateBookingReadCaches(booking)

    // Create rejection message
    const rejectionMessage = await TransporterMessage.create({
      bookingId: id,
      senderId: userId,
      receiverId: booking.buyerId,
      messageType: 'REJECTED',
      content: `Booking rejected. Reason: ${reason || 'No reason provided'}`
    })
    await invalidateBookingReadCaches(booking)

    // Create audit log
    await VehicleBookingAudit.logAction({
      bookingId: id,
      action: BOOKING_AUDIT_ACTIONS.REJECTED,
      performedBy: userId,
      details: {
        reason: reason || 'No reason provided'
      }
    })

    // Populate for response
    const populatedBooking = await VehicleBooking.findById(id)
      .populate('buyerId', 'name mobile company')
      .populate('sellerId', 'name mobile company')
      .lean()

    // Emit socket event
    try {
      const io = getIO()
      io.to(`transporter:${booking.buyerId}`).emit('booking:rejected', {
        booking: populatedBooking
      })
    } catch (err) {
      console.warn('Socket emit failed (booking:rejected):', err.message || err)
    }

    return res.status(200).json({
      success: true,
      message: 'Booking rejected successfully',
      data: { booking: populatedBooking }
    })
  } catch (error) {
    return forwardControllerError(next, error)
  }
}

/**
 * Cancel booking (by buyer before confirmation)
 * DELETE /api/vehicle-bookings/:id
 */
const cancelBooking = async (req, res, next) => {
  try {
    const { id } = req.params
    const userId = getTransporterActorId(req.user)
    if (!userId) {
      return res.status(403).json({
        success: false,
        message: 'Only transporter accounts can cancel bookings'
      })
    }
    const { reason } = req.body

    const booking = await VehicleBooking.findById(id)
    if (!booking) {
      return res
        .status(404)
        .json({ success: false, message: 'Booking not found' })
    }

    // Only buyer can cancel before confirmation
    if (booking.buyerId.toString() !== userId) {
      return res
        .status(403)
        .json({ success: false, message: 'Only the booking buyer can cancel' })
    }

    // Can only cancel if DRAFT, REQUESTED or NEGOTIATING
    // DRAFT: buyer changed mind during inquiry
    // REQUESTED/NEGOTIATING: buyer changed mind after formal submission or during negotiation
    if (!['DRAFT', 'REQUESTED', 'NEGOTIATING'].includes(booking.status)) {
      return res.status(400).json({
        success: false,
        message: `Cannot cancel booking in ${booking.status} status`
      })
    }

    await releaseBookingAssignmentResources(booking)

    const previousStatus = booking.status
    booking.status = 'CANCELLED'
    await booking.save()
    await invalidateBookingReadCaches(booking)

    // Create audit log
    await VehicleBookingAudit.logAction({
      bookingId: id,
      action: BOOKING_AUDIT_ACTIONS.CANCELLED,
      performedBy: userId,
      details: {
        reason: reason || 'Cancelled by buyer',
        previousStatus
      }
    })

    // Populate for response
    const populatedBooking = await VehicleBooking.findById(id)
      .populate('buyerId', 'name mobile company')
      .populate('sellerId', 'name mobile company')
      .lean()

    // Only emit socket event to seller if booking was formally submitted (not DRAFT)
    // DRAFT bookings were never sent to seller, so no need to notify cancellation
    if (previousStatus !== 'DRAFT') {
      try {
        const io = getIO()
        io.to(`transporter:${booking.sellerId}`).emit('booking:cancelled', {
          booking: populatedBooking
        })
      } catch (err) {
        console.warn(
          'Socket emit failed (booking:cancelled):',
          err.message || err
        )
      }
    }

    return res.status(200).json({
      success: true,
      message: 'Booking cancelled successfully',
      data: { booking: populatedBooking }
    })
  } catch (error) {
    return forwardControllerError(next, error)
  }
}

/**
 * Get booking stats for current user
 * GET /api/vehicle-bookings/stats
 */
const getBookingStats = async (req, res, next) => {
  try {
    const userId = getTransporterActorId(req.user)
    if (!userId) {
      return res.status(403).json({
        success: false,
        message: 'Only transporter accounts can view booking stats'
      })
    }

    const cacheKey = bookingStatsKey(userId)
    const cachedResponse = await getMarketplaceCache(cacheKey)
    if (cachedResponse) return res.status(200).json(cachedResponse)

    const [
      totalAsNeeded,
      totalAsVendor,
      confirmedBookings,
      completedBookings,
      rejectedBookings
    ] = await Promise.all([
      VehicleBooking.countDocuments({ buyerId: userId }),
      VehicleBooking.countDocuments({ sellerId: userId }),
      VehicleBooking.countDocuments({ buyerId: userId, status: 'CONFIRMED' }),
      VehicleBooking.countDocuments({ buyerId: userId, status: 'COMPLETED' }),
      VehicleBooking.countDocuments({ buyerId: userId, status: 'REJECTED' })
    ])

    const response = {
      success: true,
      data: {
        stats: {
          totalAsNeeded,
          totalAsVendor,
          confirmedBookings,
          completedBookings,
          rejectedBookings,
          successRate:
            totalAsNeeded > 0
              ? Math.round((confirmedBookings / totalAsNeeded) * 100)
              : 0
        }
      }
    }
    await setMarketplaceCache(cacheKey, response, MARKETPLACE_BOOKING_STATS_TTL)
    return res.status(200).json(response)
  } catch (error) {
    return forwardControllerError(next, error)
  }
}

/**
 * Submit booking request (after price negotiation in DRAFT status)
 * PUT /api/vehicle-bookings/:id/submit
 * Only buyer can submit, only from DRAFT status
 */
const submitBooking = async (req, res, next) => {
  try {
    const { id } = req.params
    const userId = getTransporterActorId(req.user)
    if (!userId) {
      return res.status(403).json({
        success: false,
        message: 'Only transporter accounts can submit bookings'
      })
    }

    const booking = await VehicleBooking.findById(id)
    if (!booking) {
      return res
        .status(404)
        .json({ success: false, message: 'Booking not found' })
    }

    // Only buyer can submit
    if (booking.buyerId.toString() !== userId) {
      return res.status(403).json({
        success: false,
        message: 'Only the buyer can submit this booking request'
      })
    }

    // Can only submit if DRAFT
    if (!['DRAFT', 'NEGOTIATING'].includes(booking.status)) {
      return res.status(400).json({
        success: false,
        message: `Cannot submit booking in ${booking.status} status`
      })
    }

    // Move from DRAFT to REQUESTED status
    booking.status = 'REQUESTED'
    booking.submittedAt = new Date()
    await booking.save()
    await invalidateBookingReadCaches(booking)

    // Create audit log
    await VehicleBookingAudit.logAction({
      bookingId: id,
      action: BOOKING_AUDIT_ACTIONS.BOOKING_SUBMITTED,
      performedBy: userId,
      details: {
        previousStatus: 'DRAFT',
        newStatus: 'REQUESTED'
      },
      notes: 'Booking formally submitted to seller after price negotiation',
      source: 'API'
    })

    // Populate for response
    const populatedBooking = await VehicleBooking.findById(id)
      .populate('buyerId', 'name mobile company')
      .populate('sellerId', 'name mobile company')
      .populate('vehicleId', 'vehicleNumber vehicleType trailerType')
      .lean()

    // NOW emit socket event to seller (booking is formally submitted)
    try {
      const io = getIO()
      io.to(`transporter:${booking.sellerId}`).emit('booking:requested', {
        booking: {
          id: populatedBooking._id,
          buyer: populatedBooking.buyerId,
          vehicle: populatedBooking.vehicleId,
          estimatedPrice: populatedBooking.estimatedPrice,
          submittedAt: booking.submittedAt,
          createdAt: populatedBooking.createdAt
        }
      })
    } catch (err) {
      console.warn(
        'Socket emit failed (booking:requested):',
        err.message || err
      )
    }

    return res.status(200).json({
      success: true,
      message: 'Booking request formally submitted to seller',
      data: { booking: populatedBooking }
    })
  } catch (error) {
    return forwardControllerError(next, error)
  }
}

const conversationListWithoutOnline = response => {
  const conversations = response?.data?.conversations
  if (!Array.isArray(conversations)) return response
  return {
    ...response,
    data: {
      ...response.data,
      conversations: conversations.map(row => {
        const transporter = row?.transporter && typeof row.transporter === 'object'
          ? { ...row.transporter }
          : row?.transporter
        if (transporter && typeof transporter === 'object') {
          delete transporter.isOnline
        }
        const next = { ...row, transporter }
        delete next.isOnline
        return next
      })
    }
  }
}

const withLiveConversationOnline = response => {
  const conversations = response?.data?.conversations
  if (!Array.isArray(conversations)) return response
  return {
    ...response,
    data: {
      ...response.data,
      conversations: conversations.map(row => {
        const id = row?.transporter?._id || row?.transporter?.id
        const online = id && typeof isTransporterOnline === 'function'
          ? !!isTransporterOnline(String(id))
          : false
        const transporter = row?.transporter && typeof row.transporter === 'object'
          ? { ...row.transporter, isOnline: online }
          : row?.transporter
        return { ...row, transporter, isOnline: online }
      })
    }
  }
}

/** Marketplace chat list, grouped by the other transporter (not booking). */
const getConversations = async (req, res, next) => {
  try {
    const userId = getTransporterActorId(req.user)
    if (!userId) {
      return res.status(403).json({
        success: false,
        message: 'Only transporter accounts can list conversations'
      })
    }

    const page = Math.max(Number(req.query.page) || 1, 1)
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100)
    const cacheKey = typeof conversationListKey === 'function'
      ? conversationListKey(userId, { page, limit })
      : null
    const cached = cacheKey ? await getMarketplaceCache(cacheKey) : null
    if (cached) return res.status(200).json(withLiveConversationOnline(cached))

    const userObjectId = new mongoose.Types.ObjectId(userId)
    const bookings = await VehicleBooking.find({
      $and: [
        { $or: [{ buyerId: userId }, { sellerId: userId }] },
        { $nor: [{ inboxHiddenBy: userObjectId }] },
      ],
    })
      .populate('buyerId', 'name mobile company')
      .populate('sellerId', 'name mobile company')
      .populate('vehicleId', 'vehicleNumber vehicleType')
      .populate('postId', 'origin destination availableFrom availableTo')
      .populate('tripId', 'status closedAt closedReason')
      .lean()

    const ids = bookings.map(b => b._id)
    if (ids.length === 0) {
      return res.status(200).json({
        success: true,
        message: 'Conversations retrieved',
        data: { conversations: [], total: 0 }
      })
    }

    const lastByBooking = await TransporterMessage.aggregate([
      { $match: { bookingId: { $in: ids } } },
      { $sort: { createdAt: -1 } },
      {
        $group: {
          _id: '$bookingId',
          lastMessageId: { $first: '$_id' }
        }
      }
    ])
    const lastIds = lastByBooking.map(x => x.lastMessageId).filter(Boolean)
    const lastMsgs = lastIds.length
      ? await TransporterMessage.find({ _id: { $in: lastIds } })
          .populate('senderId', 'name mobile company')
          .populate('receiverId', 'name mobile')
          .lean()
      : []
    const lastMap = {}
    for (const m of lastMsgs) {
      lastMap[m.bookingId.toString()] = m
    }

    const unreadAgg = await TransporterMessage.aggregate([
      {
        $match: {
          bookingId: { $in: ids },
          receiverId: new mongoose.Types.ObjectId(userId),
          status: { $ne: 'READ' }
        }
      },
      { $group: { _id: '$bookingId', count: { $sum: 1 } } }
    ])
    const unreadMap = unreadAgg.reduce((acc, u) => {
      acc[u._id.toString()] = u.count
      return acc
    }, {})

    const grouped = new Map()
    for (const b of bookings) {
      const bid = b._id.toString()
      const buyerKey = objectIdString(b.buyerId)
      const isBuyer = buyerKey === userId
      const counterparty = isBuyer ? b.sellerId : b.buyerId
      const counterpartyId = objectIdString(counterparty)
      if (!counterpartyId) continue
      const lastMessage = lastMap[bid] || null
      const uAt = b.updatedAt ? new Date(b.updatedAt).getTime() : 0
      const mAt = lastMessage?.createdAt
        ? new Date(lastMessage.createdAt).getTime()
        : 0
      const lastActivityAt = new Date(Math.max(uAt, mAt))

      const existing = grouped.get(counterpartyId)
      if (!existing) {
        grouped.set(counterpartyId, {
          transporter: {
            _id: counterpartyId,
            name: counterparty?.name || null,
            company: counterparty?.company || null,
            mobile: counterparty?.mobile || null,
            isOnline: typeof isTransporterOnline === 'function'
              ? isTransporterOnline(counterpartyId)
              : false
          },
          lastMessage,
          lastActivityAt,
          totalUnreadCount: unreadMap[bid] || 0,
          routeConversationCount: 1,
          isOnline: typeof isTransporterOnline === 'function'
            ? isTransporterOnline(counterpartyId)
            : false
        })
      } else {
        existing.totalUnreadCount += unreadMap[bid] || 0
        existing.routeConversationCount += 1
        if (lastActivityAt > existing.lastActivityAt) {
          existing.lastActivityAt = lastActivityAt
          existing.lastMessage = lastMessage
        }
      }
    }

    const allConversations = [...grouped.values()]

    allConversations.sort(
      (a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime()
    )

    const conversations = allConversations.slice((page - 1) * limit, page * limit)
    const response = {
      success: true,
      message: 'Conversations retrieved',
      data: {
        conversations,
        total: allConversations.length,
        pagination: { page, limit, pages: Math.ceil(allConversations.length / limit) }
      }
    }
    if (cacheKey) {
      await setMarketplaceCache(
        cacheKey,
        conversationListWithoutOnline(response),
        MARKETPLACE_CONVERSATION_LIST_TTL
      )
    }

    return res.status(200).json(response)
  } catch (error) {
    return forwardControllerError(next, error)
  }
}

/**
 * Booking threads for one authorized transporter pair.  The booking id remains
 * the thread identity; this endpoint only supplies the second-level overview.
 */
const getRouteConversations = async (req, res, next) => {
  try {
    const userId = getTransporterActorId(req.user)
    const { transporterId } = req.params
    if (!userId) return res.status(403).json({ success: false, message: 'Only transporter accounts can list conversations' })
    if (!mongoose.Types.ObjectId.isValid(transporterId) || transporterId === userId) {
      return res.status(400).json({ success: false, message: 'A valid other transporterId is required' })
    }

    const { filter = 'all' } = req.query
    const cacheKey = typeof routeConversationListKey === 'function'
      ? routeConversationListKey(userId, transporterId, { filter: String(filter).toLowerCase() })
      : null
    const cached = cacheKey ? await getMarketplaceCache(cacheKey) : null
    if (cached) return res.status(200).json(cached)

    const userObjectId = new mongoose.Types.ObjectId(userId)
    const otherObjectId = new mongoose.Types.ObjectId(transporterId)
    const bookings = await VehicleBooking.find({
      $and: [
        { $or: [
          { buyerId: userObjectId, sellerId: otherObjectId },
          { buyerId: otherObjectId, sellerId: userObjectId }
        ] },
        { $nor: [{ inboxHiddenBy: userObjectId }] }
      ]
    })
      .populate('vehicleId', 'vehicleNumber vehicleType')
      .populate('postId', 'origin destination vehicleType')
      .lean()

    const isUnreadFilter = String(filter).toLowerCase() === 'unread'
    const visibleBookings = bookings.filter(booking =>
      isUnreadFilter || routeStatusMatches(booking.status, filter)
    )
    const ids = visibleBookings.map(booking => booking._id)
    const [lastByBooking, unreadAgg] = await Promise.all([
      ids.length ? TransporterMessage.aggregate([
        { $match: { bookingId: { $in: ids } } },
        { $sort: { createdAt: -1 } },
        { $group: { _id: '$bookingId', lastMessageId: { $first: '$_id' } } }
      ]) : [],
      ids.length ? TransporterMessage.aggregate([
        { $match: { bookingId: { $in: ids }, receiverId: userObjectId, status: { $ne: 'READ' } } },
        { $group: { _id: '$bookingId', count: { $sum: 1 } } }
      ]) : []
    ])
    const latestIds = lastByBooking.map(item => item.lastMessageId).filter(Boolean)
    const latestMessages = latestIds.length
      ? await TransporterMessage.find({ _id: { $in: latestIds } }).lean()
      : []
    const latestByBooking = Object.fromEntries(latestMessages.map(message => [message.bookingId.toString(), message]))
    const unreadByBooking = Object.fromEntries(unreadAgg.map(item => [item._id.toString(), item.count]))

    const routes = visibleBookings.map(booking => {
      const bid = booking._id.toString()
      const post = booking.postId || {}
      const vehicle = booking.vehicleId || {}
      const lastMessage = latestByBooking[bid] || null
      return {
        bookingId: bid,
        postId: objectIdString(booking.postId),
        assignmentId: objectIdString(booking.assignmentId),
        vehicleId: objectIdString(booking.vehicleId),
        routeIndex: booking.routeIndex,
        direction: booking.direction,
        origin: geoFieldToLabel(post.origin),
        destination: geoFieldToLabel(post.destination),
        vehicleType: vehicle.vehicleType || post.vehicleType || null,
        vehicleNumber: vehicle.vehicleNumber || null,
        status: booking.status,
        agreedPrice: booking.agreedPrice,
        proposedPrice: booking.lastPriceProposal?.proposedPrice || null,
        unreadMessageCount: unreadByBooking[bid] || 0,
        lastMessage,
        lastMessageAt: lastMessage?.createdAt || booking.updatedAt
      }
    }).filter(route => !isUnreadFilter || route.unreadMessageCount > 0)
      .sort((a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime())

    const response = { success: true, data: { transporterId, routes, total: routes.length } }
    if (cacheKey) await setMarketplaceCache(cacheKey, response, MARKETPLACE_ROUTE_CONVERSATION_TTL)
    return res.status(200).json(response)
  } catch (error) {
    return forwardControllerError(next, error)
  }
}

/**
 * Hide booking thread from current user's chats list only (does not cancel booking).
 * PATCH /api/vehicle-bookings/:id/hide-from-inbox
 */
const hideBookingFromInbox = async (req, res, next) => {
  try {
    const { id } = req.params
    const userId = getTransporterActorId(req.user)
    if (!userId) {
      return res.status(403).json({
        success: false,
        message: 'Only transporter accounts can update conversations'
      })
    }

    const booking = await VehicleBooking.findById(id)
    if (!booking) {
      return res.status(404).json({
        success: false,
        message: 'Booking not found'
      })
    }

    if (
      booking.buyerId.toString() !== userId &&
      booking.sellerId.toString() !== userId
    ) {
      return res.status(403).json({
        success: false,
        message: 'You do not have access to this booking'
      })
    }

    const actorOid = new mongoose.Types.ObjectId(userId)
    await VehicleBooking.updateOne(
      { _id: id },
      { $addToSet: { inboxHiddenBy: actorOid } }
    )
    await invalidateBookingReadCaches(booking)

    return res.status(200).json({
      success: true,
      message: 'Conversation removed from your inbox'
    })
  } catch (error) {
    return forwardControllerError(next, error)
  }
}

module.exports = {
  createBooking,
  getBooking,
  getMyBookings,
  getConversations,
  getRouteConversations,
  hideBookingFromInbox,
  proposePriceOffer,
  acceptProposal,
  declineProposal,
  acceptBooking,
  rejectBooking,
  cancelBooking,
  submitBooking,
  getBookingStats
}
