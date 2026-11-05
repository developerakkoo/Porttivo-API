const {
  submitTripRating,
  updateTripRating,
  getTripRatingStatus,
  getTransporterReviews: fetchTransporterReviews,
} = require('../services/marketplaceReview.service');

/**
 * @route   POST /api/trips/:id/rating
 * @desc    Submit rating and review for a completed marketplace trip
 * @access  Private (Buyer or Seller transporter on this trip)
 */
const postTripRating = async (req, res, next) => {
  try {
    const { id: tripId } = req.params;
    const { rating, categoryRatings, reviewText, tags } = req.body;

    if (rating === undefined || rating === null) {
      return res.status(400).json({
        success: false,
        message: 'Rating (1-5) is required',
      });
    }

    const { review, updatedAggregates } = await submitTripRating({
      tripId,
      user: req.user,
      rating,
      categoryRatings,
      reviewText,
      tags,
    });

    return res.status(201).json({
      success: true,
      message: 'Rating submitted successfully',
      data: {
        review,
        transporterRating: updatedAggregates,
      },
    });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({
        success: false,
        message: err.message,
        data: err.review || null,
      });
    }
    next(err);
  }
};

/**
 * @route   PUT /api/trips/:id/rating
 * @desc    Update an existing rating within the 48-hour edit window
 * @access  Private (Author of the review)
 */
const putTripRating = async (req, res, next) => {
  try {
    const { id: tripId } = req.params;
    const { rating, categoryRatings, reviewText, tags } = req.body;

    const { review, updatedAggregates } = await updateTripRating({
      tripId,
      user: req.user,
      rating,
      categoryRatings,
      reviewText,
      tags,
    });

    return res.status(200).json({
      success: true,
      message: 'Rating updated successfully',
      data: {
        review,
        transporterRating: updatedAggregates,
      },
    });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({
        success: false,
        message: err.message,
      });
    }
    next(err);
  }
};

/**
 * @route   GET /api/trips/:id/rating
 * @desc    Get rating status for a trip (eligibility, user's rating, counterpart's rating)
 * @access  Private (Trip participants or Admin)
 */
const getTripRating = async (req, res, next) => {
  try {
    const { id: tripId } = req.params;
    const status = await getTripRatingStatus(tripId, req.user);

    return res.status(200).json({
      success: true,
      data: status,
    });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({
        success: false,
        message: err.message,
      });
    }
    next(err);
  }
};

/**
 * @route   GET /api/transporters/:transporterId/reviews
 * @desc    Get reviews and star rating distribution for a transporter profile
 * @access  Private (Authenticated users: transporters, company users, customers, admins)
 */
const getTransporterReviews = async (req, res, next) => {
  try {
    const { transporterId } = req.params;
    const { page = 1, limit = 10, star } = req.query;

    const result = await fetchTransporterReviews(transporterId, {
      page,
      limit,
      starFilter: star,
    });

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  postTripRating,
  putTripRating,
  getTripRating,
  getTransporterReviews,
};

