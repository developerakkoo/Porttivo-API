const assert = require('node:assert/strict')
const path = require('node:path')
const mongoose = require('mongoose')
const { loadWithMocks } = require('./helpers/loadWithMocks')
const { createMockRes } = require('./helpers/http')

const mockTransporterId = '507f1f77bcf86cd799439011'

const createMockTransporter = (overrides = {}) => ({
  _id: new mongoose.Types.ObjectId(mockTransporterId),
  name: 'Raj Logistics',
  company: 'Raj Fleet Pvt Ltd',
  mobile: '9876543210',
  email: 'raj@rajfleet.com',
  status: 'active',
  hasAccess: true,
  rating: 4.8,
  ratingCount: 24,
  profileImage: 'https://cdn.porttivo.com/profiles/raj.png',
  about: 'Reliable container and flatbed transport provider across Maharashtra and Gujarat.',
  baseLocation: 'Pune, Maharashtra',
  operatingCountry: 'IN',
  createdAt: new Date(Date.now() - 2 * 365.25 * 24 * 60 * 60 * 1000), // 2 years ago
  updatedAt: new Date(),
  kyc: {
    status: 'completed',
    isCompleted: true,
    adminReviewed: true,
    adminReviewedAt: new Date(),
    panNumber: 'ABCDE1234F',
    panImagePath: '/uploads/kyc/pan.jpg',
    aadhaarNumber: '123456789012',
    aadhaarImagePath: '/uploads/kyc/aadhaar.jpg',
    bankDetails: {
      isAdded: true,
      accountNumber: '1234567890',
      ifscCode: 'HDFC0001234'
    }
  },
  gstNumber: '27ABCDE1234F1Z5',
  gstVerification: {
    status: 'verified',
    verifiedAt: new Date()
  },
  cashfreeBeneficiary: {
    beneId: 'bene_12345',
    bankAccountLast4: '7890'
  },
  ...overrides
})

const loadTestController = ({
  transporterDoc = null,
  activeFleetCount = 8,
  messages = [],
  bookings = [],
  latestPost = null,
  cacheOverrides = {}
} = {}) => {
  let dbFindByIdCalls = 0

  const cacheValues = new Map()
  const mockCache = {
    MARKETPLACE_TRANSPORTER_PROFILE_TTL: 60,
    marketplaceTransporterProfileKey: id => `marketplace:transporter:${String(id)}:profile`,
    getMarketplaceCache: cacheOverrides.getMarketplaceCache || (async key => cacheValues.get(key) || null),
    setMarketplaceCache: cacheOverrides.setMarketplaceCache || (async (key, val) => {
      cacheValues.set(key, val)
      return true
    }),
    invalidateMarketplaceTransporterProfileCache: async id => {
      cacheValues.delete(`marketplace:transporter:${String(id)}:profile`)
      return true
    }
  }

  const mockTransporterModel = {
    findById: id => {
      dbFindByIdCalls++
      return {
        select: () => ({
          lean: async () => {
            if (transporterDoc === null) return null
            return { ...transporterDoc, _id: id }
          }
        }),
        lean: async () => {
          if (transporterDoc === null) return null
          return { ...transporterDoc, _id: id }
        }
      }
    }
  }

  const mockVehicleModel = {
    countDocuments: async () => activeFleetCount
  }

  const mockVehicleRouteAvailability = {
    findOne: () => ({
      sort: () => ({
        select: () => ({
          lean: async () => latestPost
        })
      })
    })
  }

  const mockTransporterMessage = {
    find: filter => ({
      sort: () => ({
        limit: () => ({
          lean: async () => {
            if (filter.receiverId) {
              return messages.filter(m => String(m.receiverId) === String(filter.receiverId))
            }
            if (filter.senderId) {
              return messages.filter(m => String(m.senderId) === String(filter.senderId))
            }
            return []
          }
        })
      })
    })
  }

  const mockVehicleBooking = {
    find: () => ({
      select: () => ({
        limit: () => ({
          lean: async () => bookings
        })
      })
    })
  }

  const service = loadWithMocks(
    path.resolve(process.cwd(), 'src/services/transporterMarketplaceProfile.service.js'),
    {
      '../models/Transporter': mockTransporterModel,
      '../models/Vehicle': mockVehicleModel,
      '../models/VehicleRouteAvailability': mockVehicleRouteAvailability,
      '../models/TransporterMessage': mockTransporterMessage,
      '../models/VehicleBooking': mockVehicleBooking
    }
  )

  const controller = loadWithMocks(
    path.resolve(process.cwd(), 'src/controllers/transporterMarketplaceProfile.controller.js'),
    {
      '../services/transporterMarketplaceProfile.service': service,
      '../utils/marketplaceCache': mockCache
    }
  )

  return {
    controller,
    service,
    mockCache,
    cacheValues,
    getDbFindByIdCalls: () => dbFindByIdCalls
  }
}

const transporterMarketplaceProfileTests = [
  {
    name: 'GET /api/transporters/:transporterId/marketplace-profile rejects invalid ObjectId format with 400',
    async run() {
      const { controller } = loadTestController()
      const req = { params: { transporterId: 'not-a-valid-object-id' } }
      const res = createMockRes()

      await controller.getMarketplaceProfile(req, res, err => { throw err })

      assert.equal(res.statusCode, 400)
      assert.equal(res.body.success, false)
      assert.match(res.body.message, /invalid transporter id/i)
    }
  },
  {
    name: 'GET /api/transporters/:transporterId/marketplace-profile returns 404 when transporter is not found',
    async run() {
      const { controller } = loadTestController({ transporterDoc: null })
      const req = { params: { transporterId: mockTransporterId } }
      const res = createMockRes()

      await controller.getMarketplaceProfile(req, res, err => { throw err })

      assert.equal(res.statusCode, 404)
      assert.equal(res.body.success, false)
      assert.match(res.body.message, /transporter not found/i)
    }
  },
  {
    name: 'GET /api/transporters/:transporterId/marketplace-profile returns 404 when transporter is blocked or disabled',
    async run() {
      const blocked = createMockTransporter({ status: 'blocked' })
      const { controller } = loadTestController({ transporterDoc: blocked })
      const req = { params: { transporterId: mockTransporterId } }
      const res = createMockRes()

      await controller.getMarketplaceProfile(req, res, err => { throw err })

      assert.equal(res.statusCode, 404)
      assert.equal(res.body.success, false)
      assert.match(res.body.message, /not available/i)
    }
  },
  {
    name: 'GET /api/transporters/:transporterId/marketplace-profile returns complete profile with all required public fields',
    async run() {
      const transporter = createMockTransporter()
      const { controller } = loadTestController({
        transporterDoc: transporter,
        activeFleetCount: 12
      })
      const req = { params: { transporterId: mockTransporterId } }
      const res = createMockRes()

      await controller.getMarketplaceProfile(req, res, err => { throw err })

      assert.equal(res.statusCode, 200)
      assert.equal(res.body.success, true)

      const profile = res.body.data.profile
      assert.ok(profile)
      assert.equal(profile.name, 'Raj Logistics')
      assert.equal(profile.company, 'Raj Fleet Pvt Ltd')
      assert.equal(profile.profileImage, 'https://cdn.porttivo.com/profiles/raj.png')
      assert.equal(profile.averageRating, 4.8)
      assert.equal(profile.totalReviews, 24)
      assert.equal(profile.totalActiveFleet, 12)
      assert.equal(profile.fleetSize, 12)
      assert.equal(profile.baseLocation, 'Pune, Maharashtra')
      assert.equal(profile.about, 'Reliable container and flatbed transport provider across Maharashtra and Gujarat.')
      assert.equal(profile.yearsWithPorttivo, 2)
      assert.match(profile.membershipDuration.label, /2 years with Porttivo/i)
      assert.equal(profile.isVerified, true)
      assert.equal(profile.verification.transporter.status, 'verified')
      assert.equal(profile.verification.pan.status, 'verified')
      assert.equal(profile.verification.gst.status, 'verified')
    }
  },
  {
    name: 'Marketplace profile never exposes sensitive information (PAN, Aadhaar, bank accounts, docs)',
    async run() {
      const transporter = createMockTransporter()
      const { controller } = loadTestController({ transporterDoc: transporter })
      const req = { params: { transporterId: mockTransporterId } }
      const res = createMockRes()

      await controller.getMarketplaceProfile(req, res, err => { throw err })

      const profile = res.body.data.profile
      assert.equal(profile.panNumber, undefined)
      assert.equal(profile.aadhaarNumber, undefined)
      assert.equal(profile.panImagePath, undefined)
      assert.equal(profile.panImage, undefined)
      assert.equal(profile.aadhaarImagePath, undefined)
      assert.equal(profile.aadhaarImage, undefined)
      assert.equal(profile.bankDetails, undefined)
      assert.equal(profile.cashfreeBeneficiary, undefined)
      assert.equal(profile.cashfreeBeneId, undefined)
      assert.equal(profile.razorpayBeneficiary, undefined)
      assert.equal(profile.pin, undefined)

      // Also ensure string representation of JSON does not contain sensitive PAN or Aadhaar
      const serialized = JSON.stringify(res.body)
      assert.ok(!serialized.includes('ABCDE1234F'), 'PAN number should not leak')
      assert.ok(!serialized.includes('123456789012'), 'Aadhaar number should not leak')
      assert.ok(!serialized.includes('HDFC0001234'), 'Bank IFSC should not leak')
    }
  },
  {
    name: 'Verification status is not granted merely because KYC documents were uploaded (admin review required)',
    async run() {
      // Documents uploaded, but admin has NOT reviewed
      const unreviewed = createMockTransporter({
        kyc: {
          status: 'completed',
          isCompleted: true,
          adminReviewed: false, // NOT reviewed by admin
          panNumber: 'ABCDE1234F',
          panImagePath: '/uploads/kyc/pan.jpg'
        },
        gstNumber: null,
        gstVerification: null
      })
      const { controller } = loadTestController({ transporterDoc: unreviewed })
      const req = { params: { transporterId: mockTransporterId } }
      const res = createMockRes()

      await controller.getMarketplaceProfile(req, res, err => { throw err })

      const profile = res.body.data.profile
      assert.equal(profile.isVerified, false)
      assert.equal(profile.verification.transporter.isVerified, false)
      assert.equal(profile.verification.transporter.status, 'pending')
      assert.equal(profile.verification.pan.isVerified, false)
      assert.equal(profile.verification.pan.status, 'pending')
      assert.equal(profile.verification.gst.isVerified, false)
      assert.equal(profile.verification.gst.status, 'not_provided')
    }
  },
  {
    name: 'Average response time and base location fallbacks calculate reliably from interaction data',
    async run() {
      const now = Date.now()
      const incomingTime = new Date(now - 45 * 60 * 1000) // 45 mins ago
      const replyTime = new Date(now - 15 * 60 * 1000) // 15 mins ago (took 30 mins to respond)

      const messages = [
        {
          _id: 'msg-1',
          bookingId: 'booking-101',
          receiverId: mockTransporterId,
          senderId: 'buyer-999',
          createdAt: incomingTime
        },
        {
          _id: 'msg-2',
          bookingId: 'booking-101',
          receiverId: 'buyer-999',
          senderId: mockTransporterId,
          createdAt: replyTime
        }
      ]

      const transporterWithoutBase = createMockTransporter({
        baseLocation: null
      })

      const latestPost = {
        origin: {
          formattedAddress: 'Navi Mumbai, Maharashtra'
        }
      }

      const { controller } = loadTestController({
        transporterDoc: transporterWithoutBase,
        messages,
        latestPost
      })

      const req = { params: { transporterId: mockTransporterId } }
      const res = createMockRes()

      await controller.getMarketplaceProfile(req, res, err => { throw err })

      const profile = res.body.data.profile
      assert.equal(profile.averageResponseTime.minutes, 30)
      assert.equal(profile.averageResponseTime.formatted, 'Within 30 mins')
      assert.equal(profile.baseLocation, 'Navi Mumbai, Maharashtra')
    }
  },
  {
    name: 'Redis caching caches profile on miss and serves cached hit without re-querying MongoDB',
    async run() {
      const transporter = createMockTransporter()
      const { controller, getDbFindByIdCalls } = loadTestController({
        transporterDoc: transporter
      })

      const req = { params: { transporterId: mockTransporterId } }
      const res1 = createMockRes()
      const res2 = createMockRes()

      // First call -> Cache MISS -> DB Query
      await controller.getMarketplaceProfile(req, res1, err => { throw err })
      assert.equal(res1.statusCode, 200)
      assert.equal(getDbFindByIdCalls(), 1)

      // Second call -> Cache HIT -> DB bypassed
      await controller.getMarketplaceProfile(req, res2, err => { throw err })
      assert.equal(res2.statusCode, 200)
      assert.equal(getDbFindByIdCalls(), 1) // still 1!
      assert.deepEqual(res2.body, res1.body)
    }
  },
  {
    name: 'Cache invalidation removes profile from Redis and forces refresh on next call',
    async run() {
      const transporter = createMockTransporter()
      const { controller, mockCache, getDbFindByIdCalls } = loadTestController({
        transporterDoc: transporter
      })

      const req = { params: { transporterId: mockTransporterId } }
      const res1 = createMockRes()
      await controller.getMarketplaceProfile(req, res1, err => { throw err })
      assert.equal(getDbFindByIdCalls(), 1)

      // Invalidate cache
      await mockCache.invalidateMarketplaceTransporterProfileCache(mockTransporterId)

      // Third call -> Cache MISS -> DB queried again
      const res3 = createMockRes()
      await controller.getMarketplaceProfile(req, res3, err => { throw err })
      assert.equal(getDbFindByIdCalls(), 2)
    }
  },
  {
    name: 'Vehicle post search and detail responses include useful transporter summary (ratings, verification, profileImage)',
    async run() {
      const vehiclePostController = require('../src/controllers/vehiclePost.controller')
      // Ensure mapTransporterSummary is correctly exported / used
      // We test through loadWithMocks to ensure structure
      const mockPost = {
        _id: 'post-99',
        transporterId: {
          _id: 'transporter-1',
          name: 'Super Express',
          company: 'Super Cargo Ltd',
          mobile: '9988776655',
          status: 'active',
          profileImage: 'https://example.com/logo.jpg',
          rating: 4.6,
          ratingCount: 15,
          kyc: {
            status: 'completed',
            isCompleted: true,
            adminReviewed: true
          }
        },
        vehicleId: null,
        vehicleType: '20ft Container',
        origin: { formattedAddress: 'Mumbai' },
        destination: null,
        destinations: [],
        routes: [],
        quantity: 1,
        slotsLeft: 1,
        status: 'active',
        createdAt: new Date(),
        updatedAt: new Date()
      }

      const mockQuery = {
        populate() { return this },
        lean: async () => mockPost
      }

      const controller = loadWithMocks(
        path.resolve(process.cwd(), 'src/controllers/vehiclePost.controller.js'),
        {
          '../models/VehicleRouteAvailability': {
            findById: () => mockQuery
          },
          '../models/VehicleRouteAssignment': {
            find: () => ({ populate: () => ({ populate: () => ({ lean: async () => [] }) }) })
          },
          '../utils/marketplaceAvailability.util': {
            getConfirmedAssignmentIds: async () => new Set(),
            filterBookableAssignments: () => [{ _id: 'as-1' }],
            hasBookableInventory: () => true
          },
          '../utils/marketplaceCache': {
            vehiclePostDetailKey: () => 'detail-key',
            getMarketplaceCache: async () => null,
            setMarketplaceCache: async () => true,
            MARKETPLACE_POST_DETAIL_TTL: 30
          },
          '../middleware/permission.middleware': {
            getTransporterId: () => 'viewer-user'
          }
        }
      )

      const res = createMockRes()
      await controller.getById(
        { params: { id: 'post-99' }, user: { id: 'viewer-user' } },
        res,
        err => { throw err }
      )

      assert.equal(res.statusCode, 200)
      const post = res.body.data.post
      assert.ok(post.transporter)
      assert.equal(post.transporter.name, 'Super Express')
      assert.equal(post.transporter.company, 'Super Cargo Ltd')
      assert.equal(post.transporter.mobile, '9988776655')
      assert.equal(post.transporter.rating, 4.6)
      assert.equal(post.transporter.ratingCount, 15)
      assert.equal(post.transporter.isVerified, true)
      assert.equal(post.transporter.profileImage, 'https://example.com/logo.jpg')
    }
  }
]

module.exports = transporterMarketplaceProfileTests

if (require.main === module) {
  ;(async () => {
    let passed = 0
    for (const t of transporterMarketplaceProfileTests) {
      try {
        await t.run()
        console.log(`PASS ${t.name}`)
        passed++
      } catch (error) {
        console.error(`FAIL ${t.name}`)
        console.error(error)
        process.exitCode = 1
      }
    }
    console.log(`\n${passed}/${transporterMarketplaceProfileTests.length} tests passed`)
  })()
}

