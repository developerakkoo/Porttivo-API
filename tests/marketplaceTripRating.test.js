const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const {
  isTripCompletedForRating,
  recalculateTransporterRating,
  submitTripRating,
  updateTripRating,
  getTripRatingStatus,
  getTransporterReviews,
} = require('../src/services/marketplaceReview.service');
const MarketplaceReview = require('../src/models/MarketplaceReview');
const Trip = require('../src/models/Trip');
const Transporter = require('../src/models/Transporter');
const Notification = require('../src/models/Notification');
const VehicleBooking = require('../src/models/VehicleBooking');

async function runTests() {
  console.log('--- Starting Marketplace Trip Rating Tests ---');

  // 1. isTripCompletedForRating tests
  assert.equal(isTripCompletedForRating(null), false, 'Null trip is not eligible');
  assert.equal(isTripCompletedForRating({ status: 'ACTIVE' }), false, 'ACTIVE status not completed');
  assert.equal(isTripCompletedForRating({ status: 'PLANNED' }), false, 'PLANNED status not completed');
  assert.equal(
    isTripCompletedForRating({ status: 'CLOSED_WITH_POD' }),
    true,
    'CLOSED_WITH_POD is completed'
  );
  assert.equal(
    isTripCompletedForRating({ status: 'CLOSED_WITHOUT_POD' }),
    true,
    'CLOSED_WITHOUT_POD is completed'
  );
  assert.equal(
    isTripCompletedForRating({ status: 'POD_PENDING', completedAt: new Date() }),
    true,
    'POD_PENDING with completedAt is completed'
  );

  console.log('✓ isTripCompletedForRating passed');

  // 2. Validation tests for submitTripRating
  try {
    await submitTripRating({
      tripId: new mongoose.Types.ObjectId(),
      user: { id: 'user1', userType: 'transporter' },
      rating: 6,
    });
    assert.fail('Should fail with rating > 5');
  } catch (err) {
    assert.match(err.message, /between 1 and 5/);
  }

  try {
    await submitTripRating({
      tripId: new mongoose.Types.ObjectId(),
      user: { id: 'user1', userType: 'transporter' },
      rating: 0,
    });
    assert.fail('Should fail with rating < 1');
  } catch (err) {
    assert.match(err.message, /between 1 and 5/);
  }

  console.log('✓ Rating score validation (1-5) passed');
  console.log('--- All synchronous checks completed successfully! ---');
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});

