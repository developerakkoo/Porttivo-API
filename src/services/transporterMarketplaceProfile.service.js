const Transporter = require('../models/Transporter')
const Vehicle = require('../models/Vehicle')
const VehicleRouteAvailability = require('../models/VehicleRouteAvailability')
const TransporterMessage = require('../models/TransporterMessage')
const VehicleBooking = require('../models/VehicleBooking')
const MarketplaceReview = require('../models/MarketplaceReview')

/**
 * Format response time in minutes into a user-friendly label
 */
const formatResponseTime = (minutes) => {
  if (minutes == null || Number.isNaN(minutes)) return 'N/A'
  if (minutes <= 15) return 'Within 15 mins'
  if (minutes <= 30) return 'Within 30 mins'
  if (minutes <= 60) return 'Within 1 hour'
  if (minutes <= 120) return 'Within 2 hours'
  if (minutes <= 1440) {
    const hours = Math.round(minutes / 60)
    return `Within ${hours} ${hours === 1 ? 'hour' : 'hours'}`
  }
  const days = Math.round(minutes / 1440)
  return `Within ${days} ${days === 1 ? 'day' : 'days'}`
}

/**
 * Calculate average response time for a transporter using reliable chat & booking interaction data
 */
const calculateAverageResponseTime = async (transporterId) => {
  try {
    const samplesInMinutes = []

    // 1. Message responses: Find incoming messages where receiver was this transporter
    const incomingMessages = await TransporterMessage.find({
      receiverId: transporterId
    })
      .sort({ createdAt: 1 })
      .limit(100)
      .lean()

    if (incomingMessages && incomingMessages.length > 0) {
      // Group by thread (bookingId or quoteId)
      const threadMap = {}
      for (const msg of incomingMessages) {
        const threadKey = msg.bookingId ? `booking:${msg.bookingId}` : msg.quoteId ? `quote:${msg.quoteId}` : null
        if (!threadKey) continue
        if (!threadMap[threadKey]) threadMap[threadKey] = []
        threadMap[threadKey].push(msg)
      }

      for (const [threadKey, inMsgs] of Object.entries(threadMap)) {
        const [type, threadId] = threadKey.split(':')
        const filter = {
          senderId: transporterId,
          ...(type === 'booking' ? { bookingId: threadId } : { quoteId: threadId })
        }
        const replies = await TransporterMessage.find(filter)
          .sort({ createdAt: 1 })
          .limit(50)
          .lean()

        if (replies && replies.length > 0) {
          for (const inMsg of inMsgs) {
            const inTime = new Date(inMsg.createdAt).getTime()
            const firstReply = replies.find(r => new Date(r.createdAt).getTime() > inTime)
            if (firstReply) {
              const diffMinutes = (new Date(firstReply.createdAt).getTime() - inTime) / (1000 * 60)
              if (diffMinutes >= 0.1 && diffMinutes <= 10080) { // between 6 seconds and 7 days
                samplesInMinutes.push(diffMinutes)
              }
            }
          }
        }
      }
    }

    // 2. Booking responses: When buyer submitted booking, how fast did seller act?
    const bookings = await VehicleBooking.find({
      sellerId: transporterId,
      submittedAt: { $ne: null }
    })
      .select('submittedAt acceptedAt rejectedAt lastPriceProposal createdAt')
      .limit(50)
      .lean()

    if (bookings && bookings.length > 0) {
      for (const b of bookings) {
        const subTime = new Date(b.submittedAt).getTime()
        const actionTime =
          b.acceptedAt ? new Date(b.acceptedAt).getTime() :
          b.rejectedAt ? new Date(b.rejectedAt).getTime() :
          b.lastPriceProposal?.proposedAt ? new Date(b.lastPriceProposal.proposedAt).getTime() :
          null

        if (actionTime && actionTime > subTime) {
          const diffMinutes = (actionTime - subTime) / (1000 * 60)
          if (diffMinutes >= 0.1 && diffMinutes <= 10080) {
            samplesInMinutes.push(diffMinutes)
          }
        }
      }
    }

    if (samplesInMinutes.length === 0) {
      return {
        minutes: null,
        formatted: 'N/A'
      }
    }

    const avgMinutes = Math.round(
      samplesInMinutes.reduce((sum, val) => sum + val, 0) / samplesInMinutes.length
    )

    return {
      minutes: avgMinutes,
      formatted: formatResponseTime(avgMinutes)
    }
  } catch (error) {
    return {
      minutes: null,
      formatted: 'N/A'
    }
  }
}

/**
 * Compute membership duration using calendar difference
 */
const calculateMembershipDuration = (createdAt) => {
  const createdDate = createdAt ? new Date(createdAt) : new Date()
  const now = new Date()

  let years = now.getFullYear() - createdDate.getFullYear()
  let months = now.getMonth() - createdDate.getMonth()

  if (now.getDate() < createdDate.getDate()) {
    months--
  }
  if (months < 0) {
    years--
    months += 12
  }
  years = Math.max(0, years)
  months = Math.max(0, months)

  let label = 'New member'
  if (years >= 1) {
    label = `${years} ${years === 1 ? 'year' : 'years'} with Porttivo`
  } else if (months >= 1) {
    label = `${months} ${months === 1 ? 'month' : 'months'} with Porttivo`
  } else {
    label = 'Less than 1 month with Porttivo'
  }

  return {
    yearsWithPorttivo: years,
    memberSince: createdDate,
    label
  }
}

/**
 * Resolve base location
 */
const resolveBaseLocation = async (transporter) => {
  if (transporter.baseLocation && String(transporter.baseLocation).trim()) {
    return String(transporter.baseLocation).trim()
  }

  // Fallback to origin of the latest active vehicle post
  try {
    const post = await VehicleRouteAvailability.findOne({
      transporterId: transporter._id,
      status: 'active'
    })
      .sort({ createdAt: -1 })
      .select('origin')
      .lean()

    if (post?.origin?.formattedAddress) {
      return post.origin.formattedAddress
    }
  } catch (error) {}

  return null
}

/**
 * Determine verification statuses for transporter, PAN and GST
 * Notice: Do not assume verification just because documents were uploaded;
 * admin review and status must be verified.
 */
const resolveVerificationStatuses = (transporter) => {
  const kyc = transporter.kyc || {}
  const isKycComplete = Boolean(
    (kyc.status === 'completed' || kyc.isCompleted === true) &&
    kyc.adminReviewed === true
  )

  // 1. Transporter verification
  const isTransporterVerified = Boolean(
    isKycComplete &&
    transporter.status === 'active' &&
    transporter.hasAccess !== false
  )

  let transporterStatus = 'unverified'
  if (kyc.status === 'rejected') {
    transporterStatus = 'rejected'
  } else if (isTransporterVerified) {
    transporterStatus = 'verified'
  } else if (kyc.submittedAt || kyc.panNumber || kyc.aadhaarNumber) {
    transporterStatus = 'pending'
  }

  // 2. PAN verification
  const hasPan = Boolean(kyc.panNumber)
  const isPanVerified = Boolean(
    hasPan &&
    kyc.adminReviewed === true &&
    (kyc.status === 'completed' || kyc.isCompleted === true)
  )

  let panStatus = 'not_uploaded'
  if (hasPan) {
    if (kyc.status === 'rejected') {
      panStatus = 'rejected'
    } else if (isPanVerified) {
      panStatus = 'verified'
    } else {
      panStatus = 'pending'
    }
  }

  // 3. GST verification
  const hasGst = Boolean(transporter.gstNumber)
  const isGstVerified = Boolean(
    hasGst &&
    transporter.gstVerification?.status === 'verified'
  )

  let gstStatus = 'not_provided'
  if (hasGst) {
    gstStatus = transporter.gstVerification?.status || 'pending'
  }

  return {
    transporter: {
      isVerified: isTransporterVerified,
      status: transporterStatus
    },
    pan: {
      isVerified: isPanVerified,
      status: panStatus
    },
    gst: {
      isVerified: isGstVerified,
      status: gstStatus
    },
    isVerified: isTransporterVerified
  }
}

/**
 * Get Marketplace Transporter Profile
 * Never exposes private KYC documents, full account numbers, beneficiary IDs or PAN/Aadhaar numbers.
 */
const getMarketplaceTransporterProfile = async (transporterId) => {
  const transporter = await Transporter.findById(transporterId)
    .select('-pin')
    .lean()

  if (!transporter) {
    return null
  }

  const [totalActiveFleet, averageResponseTime, baseLocation, recentReviews] = await Promise.all([
    Vehicle.countDocuments({
      transporterId: transporter._id,
      status: 'active'
    }),
    calculateAverageResponseTime(transporter._id),
    resolveBaseLocation(transporter),
    MarketplaceReview.find({
      toTransporterId: transporter._id,
      status: 'ACTIVE'
    })
      .populate('fromTransporterId', 'name company profileImage')
      .sort({ createdAt: -1 })
      .limit(3)
      .lean()
      .catch(() => [])
  ])

  const membership = calculateMembershipDuration(transporter.createdAt)
  const verification = resolveVerificationStatuses(transporter)

  const rating = transporter.rating != null ? Number(Number(transporter.rating).toFixed(1)) : null
  const ratingCount = transporter.ratingCount || 0

  return {
    transporterId: transporter._id,
    name: transporter.name || null,
    company: transporter.company || null,
    profileImage: transporter.profileImage || null,
    averageRating: rating,
    totalReviews: ratingCount,
    rating,
    ratingCount,
    recentReviews: (recentReviews || []).map((r) => ({
      id: r._id,
      rating: r.rating,
      categoryRatings: r.categoryRatings,
      reviewText: r.reviewText,
      tags: r.tags,
      createdAt: r.createdAt,
      reviewer: {
        id: r.fromTransporterId?._id || null,
        name: r.fromTransporterId?.name || null,
        company: r.fromTransporterId?.company || null,
        profileImage: r.fromTransporterId?.profileImage || null,
      },
    })),
    membershipDuration: membership,
    yearsWithPorttivo: membership.yearsWithPorttivo,
    memberSince: membership.memberSince,
    totalActiveFleet,
    fleetSize: totalActiveFleet,
    baseLocation,
    averageResponseTime,
    about: transporter.about || null,
    verification: {
      transporter: verification.transporter,
      pan: verification.pan,
      gst: verification.gst
    },
    isVerified: verification.isVerified,
    transporterVerificationStatus: verification.transporter.status,
    panVerificationStatus: verification.pan.status,
    gstVerificationStatus: verification.gst.status,
    operatingCountry: transporter.operatingCountry || 'IN',
    status: transporter.status || 'active'
  }
}

module.exports = {
  formatResponseTime,
  calculateAverageResponseTime,
  calculateMembershipDuration,
  resolveBaseLocation,
  resolveVerificationStatuses,
  getMarketplaceTransporterProfile
}
