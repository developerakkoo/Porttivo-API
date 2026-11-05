const mongoose = require('mongoose');

const marketplaceReviewSchema = new mongoose.Schema(
  {
    tripId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Trip',
      required: true,
    },
    bookingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'VehicleBooking',
      default: null,
      index: true,
    },
    requirementId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Requirement',
      default: null,
      index: true,
    },
    fromTransporterId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Transporter',
      required: true,
      index: true,
    },
    toTransporterId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Transporter',
      required: true,
      index: true,
    },
    role: {
      type: String,
      enum: ['BUYER_TO_SELLER', 'SELLER_TO_BUYER'],
      required: true,
      index: true,
    },
    rating: {
      type: Number,
      required: [true, 'Rating is required'],
      min: [1, 'Rating must be at least 1'],
      max: [5, 'Rating cannot exceed 5'],
    },
    categoryRatings: {
      punctuality: { type: Number, min: 1, max: 5, default: null },
      communication: { type: Number, min: 1, max: 5, default: null },
      vehicleCondition: { type: Number, min: 1, max: 5, default: null },
      driverBehavior: { type: Number, min: 1, max: 5, default: null },
      paymentTimeliness: { type: Number, min: 1, max: 5, default: null },
      cargoReadiness: { type: Number, min: 1, max: 5, default: null },
    },
    reviewText: {
      type: String,
      trim: true,
      maxlength: [1000, 'Review comment cannot exceed 1000 characters'],
      default: null,
    },
    tags: {
      type: [String],
      default: [],
    },
    status: {
      type: String,
      enum: ['ACTIVE', 'REPORTED', 'HIDDEN_BY_ADMIN'],
      default: 'ACTIVE',
      index: true,
    },
    isPublic: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true }
);

// Enforce one review per party per trip
marketplaceReviewSchema.index(
  { tripId: 1, fromTransporterId: 1 },
  { unique: true }
);

marketplaceReviewSchema.index({ toTransporterId: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('MarketplaceReview', marketplaceReviewSchema);
