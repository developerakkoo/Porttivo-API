const mongoose = require('mongoose');
const MarketplaceReview = require('../models/MarketplaceReview');
const Trip = require('../models/Trip');
const Transporter = require('../models/Transporter');
const Notification = require('../models/Notification');
const VehicleBooking = require('../models/VehicleBooking');
const { isMarketplaceBookingTrip, isTripSeller, isTripBuyer } = require('./tripAccess.service');
const { getTransporterId } = require('../middleware/permission.middleware');
const { invalidateMarketplaceTransporterProfileCache } = require('../utils/marketplaceCache');
const { invalidateTripReadCache } = require('../utils/tripReadCache');
const { getIO } = require('./socket.service');
const { CLOSED_TRIP_STATUSES } = require('../utils/tripState');

/**
 * Check if a trip is completed or closed and thus eligible for rating.
 */
const isTripCompletedForRating = (trip) => {
  if (!trip) return false;
  return (
    CLOSED_TRIP_STATUSES.includes(trip.status) ||
    trip.status === 'POD_PENDING' ||
    Boolean(trip.completedAt)
  );
};

/**
 * Recalculate average rating and review count for a transporter.
 */
const recalculateTransporterRating = async (transporterId) => {
  if (!transporterId) return { rating: null, ratingCount: 0 };

  const objectId =
    typeof transporterId === 'string'
      ? new mongoose.Types.ObjectId(transporterId)
      : transporterId;

  const result = await MarketplaceReview.aggregate([
    {
      $match: {
        toTransporterId: objectId,
        status: 'ACTIVE',
      },
    },
    {
      $group: {
        _id: null,
        avgRating: { $avg: '$rating' },
        count: { $sum: 1 },
      },
    },
  ]);

  let rating = null;
  let ratingCount = 0;

  if (result && result.length > 0) {
    rating = Math.round(result[0].avgRating * 10) / 10;
    ratingCount = result[0].count;
  }

  await Transporter.findByIdAndUpdate(objectId, {
    $set: { rating, ratingCount },
  });

  try {
    await invalidateMarketplaceTransporterProfileCache(objectId.toString());
  } catch (err) {
    console.warn('Failed to invalidate marketplace cache after rating:', err.message);
  }

  return { rating, ratingCount };
};

/**
 * Resolve whether the user is Buyer or Seller on this marketplace trip.
 */
const resolveTripParties = async (trip, user) => {
  const viewerTransporterId = getTransporterId(user);
  if (!viewerTransporterId) return null;

  const sellerId =
    trip.transporterId?._id?.toString?.() || trip.transporterId?.toString?.();

  let buyerId =
    trip.customerId?._id?.toString?.() || trip.customerId?.toString?.();

  if (!buyerId && trip.bookingId) {
    const booking = await VehicleBooking.findById(trip.bookingId).select('buyerId').lean();
    buyerId = booking?.buyerId?.toString?.() ?? null;
  }

  const isSeller = sellerId && sellerId === viewerTransporterId;
  const isBuyer = buyerId && buyerId === viewerTransporterId;

  if (!isSeller && !isBuyer) {
    return null;
  }

  return {
    viewerTransporterId,
    sellerId,
    buyerId,
    role: isBuyer ? 'BUYER_TO_SELLER' : 'SELLER_TO_BUYER',
    fromTransporterId: viewerTransporterId,
    toTransporterId: isBuyer ? sellerId : buyerId,
  };
};

/**
 * Submit rating & review for a completed marketplace trip.
 */
const submitTripRating = async ({
  tripId,
  user,
  rating,
  categoryRatings = {},
  reviewText = null,
  tags = [],
}) => {
  const numRating = Number(rating);
  if (Number.isNaN(numRating) || numRating < 1 || numRating > 5) {
    const err = new Error('Rating must be a number between 1 and 5');
    err.status = 400;
    throw err;
  }

  const trip = await Trip.findById(tripId).lean();
  if (!trip) {
    const err = new Error('Trip not found');
    err.status = 404;
    throw err;
  }

  if (!isMarketplaceBookingTrip(trip)) {
    const err = new Error('Ratings are only supported for marketplace & network trips');
    err.status = 400;
    throw err;
  }

  if (!isTripCompletedForRating(trip)) {
    const err = new Error('Rating can only be submitted once the trip has been completed');
    err.status = 400;
    throw err;
  }

  const parties = await resolveTripParties(trip, user);
  if (!parties) {
    const err = new Error('Access denied. You are not a registered party on this marketplace trip');
    err.status = 403;
    throw err;
  }

  // Check if review already submitted
  const existingReview = await MarketplaceReview.findOne({
    tripId: trip._id,
    fromTransporterId: parties.fromTransporterId,
  });

  if (existingReview) {
    const err = new Error('You have already submitted a rating for this trip');
    err.status = 409;
    err.review = existingReview;
    throw err;
  }

  // Create review
  const review = await MarketplaceReview.create({
    tripId: trip._id,
    bookingId: trip.bookingId || null,
    requirementId: trip.requirementId || null,
    fromTransporterId: parties.fromTransporterId,
    toTransporterId: parties.toTransporterId,
    role: parties.role,
    rating: Math.round(numRating * 10) / 10,
    categoryRatings: {
      punctuality: categoryRatings.punctuality ? Number(categoryRatings.punctuality) : null,
      communication: categoryRatings.communication ? Number(categoryRatings.communication) : null,
      vehicleCondition: categoryRatings.vehicleCondition ? Number(categoryRatings.vehicleCondition) : null,
      driverBehavior: categoryRatings.driverBehavior ? Number(categoryRatings.driverBehavior) : null,
      paymentTimeliness: categoryRatings.paymentTimeliness ? Number(categoryRatings.paymentTimeliness) : null,
      cargoReadiness: categoryRatings.cargoReadiness ? Number(categoryRatings.cargoReadiness) : null,
    },
    reviewText: reviewText?.trim() || null,
    tags: Array.isArray(tags) ? tags.map((t) => String(t).trim()).filter(Boolean) : [],
    status: 'ACTIVE',
    isPublic: true,
  });

  // Recalculate recipient's average rating
  const updatedAggregates = await recalculateTransporterRating(parties.toTransporterId);

  // Invalidate trip read cache
  try {
    await invalidateTripReadCache(trip._id.toString());
  } catch (err) {
    console.warn('Trip read cache invalidation failed:', err.message);
  }

  // Real-time notification to reviewee
  try {
    const reviewerTransporter = await Transporter.findById(parties.fromTransporterId)
      .select('name company')
      .lean();
    const reviewerName = reviewerTransporter?.company || reviewerTransporter?.name || 'A partner transporter';

    await Notification.create({
      userId: parties.toTransporterId,
      userType: 'TRANSPORTER',
      type: 'TRIP_RATING_RECEIVED',
      title: 'New Trip Rating Received',
      message: `${reviewerName} gave your trip a ${numRating}★ rating.`,
      data: {
        tripId: trip._id,
        reviewId: review._id,
        rating: numRating,
        role: parties.role,
      },
      priority: 'normal',
    });

    const io = getIO();
    if (io) {
      io.to(`transporter:${parties.toTransporterId}`).emit('marketplace:rating_received', {
        tripId: trip._id,
        reviewId: review._id,
        rating: numRating,
        ratingCount: updatedAggregates.ratingCount,
        averageRating: updatedAggregates.rating,
      });
    }
  } catch (notifyErr) {
    console.warn('Rating notification failed:', notifyErr.message || notifyErr);
  }

  return { review, updatedAggregates };
};

/**
 * Update existing rating (allowed within 48 hours of creation)
 */
const updateTripRating = async ({
  tripId,
  user,
  rating,
  categoryRatings = {},
  reviewText = null,
  tags = [],
}) => {
  const viewerTransporterId = getTransporterId(user);
  if (!viewerTransporterId) {
    const err = new Error('Access denied. Transporter account required');
    err.status = 403;
    throw err;
  }

  const review = await MarketplaceReview.findOne({
    tripId,
    fromTransporterId: viewerTransporterId,
  });

  if (!review) {
    const err = new Error('No review found for this trip to update');
    err.status = 404;
    throw err;
  }

  // 48-hour edit window
  const hoursSinceCreation = (Date.now() - new Date(review.createdAt).getTime()) / (1000 * 60 * 60);
  if (hoursSinceCreation > 48) {
    const err = new Error('Reviews can only be edited within 48 hours of submission');
    err.status = 400;
    throw err;
  }

  if (rating !== undefined) {
    const numRating = Number(rating);
    if (Number.isNaN(numRating) || numRating < 1 || numRating > 5) {
      const err = new Error('Rating must be a number between 1 and 5');
      err.status = 400;
      throw err;
    }
    review.rating = Math.round(numRating * 10) / 10;
  }

  if (reviewText !== undefined) {
    review.reviewText = reviewText?.trim() || null;
  }

  if (tags !== undefined && Array.isArray(tags)) {
    review.tags = tags.map((t) => String(t).trim()).filter(Boolean);
  }

  if (categoryRatings) {
    review.categoryRatings = {
      ...review.categoryRatings,
      ...categoryRatings,
    };
  }

  await review.save();

  const updatedAggregates = await recalculateTransporterRating(review.toTransporterId);

  return { review, updatedAggregates };
};

/**
 * Get rating status for a trip (whether caller can rate, whether caller has rated, and any counterparty rating).
 */
const getTripRatingStatus = async (tripId, user) => {
  const trip = await Trip.findById(tripId).lean();
  if (!trip) {
    const err = new Error('Trip not found');
    err.status = 404;
    throw err;
  }

  const isMarketplace = isMarketplaceBookingTrip(trip);
  const isCompleted = isTripCompletedForRating(trip);
  const parties = isMarketplace ? await resolveTripParties(trip, user) : null;

  if (!isMarketplace || !parties) {
    return {
      isMarketplaceTrip: isMarketplace,
      isTripCompleted: isCompleted,
      canRate: false,
      hasRated: false,
      reason: !isMarketplace
        ? 'Not a marketplace trip'
        : 'User is not an authorized buyer or seller on this trip',
      myReview: null,
      counterpartReview: null,
    };
  }

  const [myReview, counterpartReview] = await Promise.all([
    MarketplaceReview.findOne({
      tripId: trip._id,
      fromTransporterId: parties.fromTransporterId,
    })
      .populate('toTransporterId', 'name company profileImage')
      .lean(),
    MarketplaceReview.findOne({
      tripId: trip._id,
      fromTransporterId: parties.toTransporterId,
    })
      .populate('fromTransporterId', 'name company profileImage')
      .lean(),
  ]);

  const canRate = isCompleted && !myReview;

  return {
    isMarketplaceTrip: true,
    isTripCompleted: isCompleted,
    canRate,
    hasRated: Boolean(myReview),
    role: parties.role,
    counterpartyTransporterId: parties.toTransporterId,
    myReview: myReview || null,
    counterpartReview: counterpartReview || null,
  };
};

/**
 * Get paginated reviews and star breakdown for a Transporter profile.
 */
const getTransporterReviews = async (transporterId, options = {}) => {
  const { page = 1, limit = 10, starFilter = null } = options;
  const skip = (Math.max(1, Number(page)) - 1) * Math.max(1, Number(limit));
  const take = Math.min(50, Math.max(1, Number(limit)));

  const objectId =
    typeof transporterId === 'string'
      ? new mongoose.Types.ObjectId(transporterId)
      : transporterId;

  const matchCondition = {
    toTransporterId: objectId,
    status: 'ACTIVE',
  };

  if (starFilter && Number(starFilter) >= 1 && Number(starFilter) <= 5) {
    const star = Math.floor(Number(starFilter));
    matchCondition.rating = { $gte: star, $lt: star + 1 };
  }

  const [reviews, totalCount, distributionData] = await Promise.all([
    MarketplaceReview.find(matchCondition)
      .populate('fromTransporterId', 'name company profileImage')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(take)
      .lean(),
    MarketplaceReview.countDocuments(matchCondition),
    MarketplaceReview.aggregate([
      {
        $match: {
          toTransporterId: objectId,
          status: 'ACTIVE',
        },
      },
      {
        $group: {
          _id: { $floor: '$rating' },
          count: { $sum: 1 },
        },
      },
    ]),
  ]);

  // Build star distribution map (1 through 5)
  const distribution = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  let allReviewsCount = 0;
  for (const item of distributionData) {
    const star = Math.min(5, Math.max(1, Number(item._id)));
    distribution[star] = item.count;
    allReviewsCount += item.count;
  }

  const distributionWithPercentage = {};
  for (let s = 1; s <= 5; s++) {
    const count = distribution[s] || 0;
    const percentage = allReviewsCount > 0 ? Math.round((count / allReviewsCount) * 100) : 0;
    distributionWithPercentage[s] = { count, percentage };
  }

  return {
    total: totalCount,
    allReviewsCount,
    page: Number(page),
    limit: take,
    totalPages: Math.ceil(totalCount / take) || 1,
    distribution: distributionWithPercentage,
    reviews: reviews.map((r) => ({
      id: r._id,
      tripId: r.tripId,
      rating: r.rating,
      categoryRatings: r.categoryRatings,
      reviewText: r.reviewText,
      tags: r.tags,
      role: r.role,
      createdAt: r.createdAt,
      reviewer: {
        id: r.fromTransporterId?._id || null,
        name: r.fromTransporterId?.name || null,
        company: r.fromTransporterId?.company || null,
        profileImage: r.fromTransporterId?.profileImage || null,
      },
    })),
  };
};

/**
 * Send notification to prompt Buyer to rate once trip has reached closed/completed state.
 */
const sendTripRatingPromptNotification = async (trip) => {
  if (!trip || !isMarketplaceBookingTrip(trip)) return;

  try {
    let buyerTransporterId =
      trip.customerId?._id?.toString?.() || trip.customerId?.toString?.();

    if (!buyerTransporterId && trip.bookingId) {
      const booking = await VehicleBooking.findById(trip.bookingId).select('buyerId').lean();
      buyerTransporterId = booking?.buyerId?.toString?.() ?? null;
    }

    if (!buyerTransporterId) return;

    // Check if buyer has already rated
    const existing = await MarketplaceReview.findOne({
      tripId: trip._id,
      fromTransporterId: buyerTransporterId,
    }).lean();

    if (existing) return;

    const seller = await Transporter.findById(trip.transporterId).select('company name').lean();
    const sellerName = seller?.company || seller?.name || 'the transporter';

    await Notification.create({
      userId: buyerTransporterId,
      userType: 'TRANSPORTER',
      type: 'TRIP_RATING_REQUEST',
      title: 'Rate Your Completed Trip',
      message: `Trip ${trip.tripId} is completed. How was your experience with ${sellerName}? Tap to leave a rating.`,
      data: {
        tripId: trip._id,
        publicTripId: trip.tripId,
        bookingId: trip.bookingId || null,
        canRate: true,
      },
      priority: 'high',
    });

    const io = getIO();
    if (io) {
      io.to(`transporter:${buyerTransporterId}`).emit('trip:rating_prompt', {
        tripId: trip._id,
        publicTripId: trip.tripId,
        canRate: true,
        sellerName,
      });
    }
  } catch (err) {
    console.warn('sendTripRatingPromptNotification skipped:', err.message || err);
  }
};

module.exports = {
  isTripCompletedForRating,
  recalculateTransporterRating,
  submitTripRating,
  updateTripRating,
  getTripRatingStatus,
  getTransporterReviews,
  sendTripRatingPromptNotification,
};

