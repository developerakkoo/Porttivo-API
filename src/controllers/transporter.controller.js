const Transporter = require('../models/Transporter')
const Vehicle = require('../models/Vehicle')
const Trip = require('../models/Trip')
const Driver = require('../models/Driver')
const { normalizeOperatingCountry } = require('../constants/operatingCountries')
const {
  validateMobile,
  cleanMobile,
  validatePin,
  validateEmail,
  normalizeEmail
} = require('../utils/validation')
const { TRIP_STATUS } = require('../utils/tripState')
const { getCache, setCache, deleteCache, deleteCachePattern } = require('../utils/cache')
const { profileKycFields } = require('../services/kyc.service')
const { invalidateMarketplaceTransporterProfileCache } = require('../utils/marketplaceCache')
// const { info } = require('../utils/logger')
const logger = require('../utils/logger')
/**
 * Get transporter profile
 * GET /api/transporters/profile
 */
const getProfile = async (req, res, next) => {
  try {
    const transporterId = req.user.id
    const cacheKey = `transporter:profile:${transporterId}`

    // 1. Check Redis cache first
    const cachedProfile = await getCache(cacheKey)

    if (cachedProfile) {
      logger.info(`PROFILE CACHE HIT: ${cacheKey}`)
      return res.status(200).json(cachedProfile)
    }

    // Cache MISS
    logger.info(`PROFILE CACHE MISS: ${cacheKey}`)

    // 2. Fetch from MongoDB on cache miss
    logger.info(`PROFILE DB QUERY: ${transporterId}`)

    const transporter = await Transporter.findById(transporterId).select('-pin')

    if (!transporter) {
      return res.status(404).json({
        success: false,
        message: 'Transporter not found'
      })
    }

    const isKycCompleted =
      transporter.kyc?.status === 'completed' || transporter.kyc?.isCompleted === true
    const kycStatus = transporter.kyc?.status || 'pending'
    const kycMessage = isKycCompleted
      ? null
      : 'KYC verification required. Please complete your KYC to access the network and marketplace.'

    const response = {
      success: true,
      message: 'Profile retrieved successfully',
      data: {
        transporter: {
          id: transporter._id,
          mobile: transporter.mobile,
          name: transporter.name,
          email: transporter.email,
          company: transporter.company,
          operatingCountry: transporter.operatingCountry,
          status: transporter.status,
          hasAccess: transporter.hasAccess,
          hasPinSet: transporter.hasPinSet(),
          walletBalance: transporter.walletBalance,
          profileImage: transporter.profileImage || null,
          about: transporter.about || null,
          baseLocation: transporter.baseLocation || null,
          kycStatus,
          isKycCompleted,
          kycMessage,
          createdAt: transporter.createdAt,
          updatedAt: transporter.updatedAt,
          ...profileKycFields(transporter)
        }
      }
    }

    // 3. Cache response for 10 minutes (600 seconds)
    await setCache(cacheKey, response, 10 * 60)

    return res.status(200).json(response)
  } catch (error) {
    next(error)
  }
}

/**
 * Update transporter profile
 * PUT /api/transporters/profile
 */
const updateProfile = async (req, res, next) => {
  try {
    const { name, email, company, operatingCountry, about, baseLocation, profileImage } = req.body

    // Build update object
    const updateData = {}
    if (name !== undefined) updateData.name = name?.trim()
    if (email !== undefined) {
      const normalizedEmail = normalizeEmail(email)
      if (normalizedEmail && !validateEmail(normalizedEmail)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid email format'
        })
      }
      updateData.email = normalizedEmail || null
    }
    if (company !== undefined) updateData.company = company?.trim()
    if (about !== undefined) updateData.about = about ? String(about).trim() : null
    if (baseLocation !== undefined) updateData.baseLocation = baseLocation ? String(baseLocation).trim() : null
    if (profileImage !== undefined) updateData.profileImage = profileImage ? String(profileImage).trim() : null
    if (operatingCountry !== undefined) {
      const normalizedOperatingCountry =
        normalizeOperatingCountry(operatingCountry)
      if (!normalizedOperatingCountry) {
        return res.status(400).json({
          success: false,
          message: 'Invalid operating country'
        })
      }
      updateData.operatingCountry = normalizedOperatingCountry
    }

    // Update transporter
    const transporter = await Transporter.findByIdAndUpdate(
      req.user.id,
      updateData,
      {
        new: true,
        runValidators: true
      }
    ).select('-pin')

    if (!transporter) {
      return res.status(404).json({
        success: false,
        message: 'Transporter not found'
      })
    }

    // Invalidate profile cache
    const profileCacheKey = `transporter:profile:${req.user.id}`
    await deleteCache(profileCacheKey)
    await invalidateMarketplaceTransporterProfileCache(req.user.id)
    await deleteCachePattern('admin:dashboard-stats:*')
    await deleteCachePattern('admin:analytics:*')
    await deleteCachePattern('admin:transporters:*')
    await deleteCachePattern('admin:transporters-with-vehicles:*')
    logger.info('ADMIN CACHE INVALIDATION', {
      patterns: [
        'admin:dashboard-stats:*',
        'admin:analytics:*',
        'admin:transporters:*',
        'admin:transporters-with-vehicles:*'
      ]
    })
    logger.info(`PROFILE CACHE REMOVE: ${profileCacheKey}`)

    const isKycCompleted =
      transporter.kyc?.status === 'completed' || transporter.kyc?.isCompleted === true
    const kycStatus = transporter.kyc?.status || 'pending'
    const kycMessage = isKycCompleted
      ? null
      : 'KYC verification required. Please complete your KYC to access the network and marketplace.'

    return res.status(200).json({
      success: true,
      message: 'Profile updated successfully',
      data: {
        transporter: {
          id: transporter._id,
          mobile: transporter.mobile,
          name: transporter.name,
          email: transporter.email,
          company: transporter.company,
          operatingCountry: transporter.operatingCountry,
          status: transporter.status,
          hasAccess: transporter.hasAccess,
          hasPinSet: transporter.hasPinSet(),
          walletBalance: transporter.walletBalance,
          kycStatus,
          isKycCompleted,
          kycMessage,
          createdAt: transporter.createdAt,
          updatedAt: transporter.updatedAt,
          ...profileKycFields(transporter)
        }
      }
    })
  } catch (error) {
    next(error)
  }
}

/**
 * Set PIN for transporter
 * PUT /api/transporters/set-pin
 */
const setPin = async (req, res, next) => {
  try {
    const { pin } = req.body

    // Validation
    if (!pin) {
      return res.status(400).json({
        success: false,
        message: 'PIN is required'
      })
    }

    if (!validatePin(pin)) {
      return res.status(400).json({
        success: false,
        message: 'PIN must be 4 digits'
      })
    }

    // Find transporter and update PIN
    const transporter = await Transporter.findById(req.user.id).select('+pin')

    if (!transporter) {
      return res.status(404).json({
        success: false,
        message: 'Transporter not found'
      })
    }

    // Set PIN (will be hashed by pre-save hook)
    transporter.pin = pin
    await transporter.save()

    // Invalidate profile cache
    const profileCacheKey = `transporter:profile:${req.user.id}`
    await deleteCache(profileCacheKey)
    await deleteCachePattern('admin:dashboard-stats:*')
    await deleteCachePattern('admin:analytics:*')
    await deleteCachePattern('admin:transporters:*')
    await deleteCachePattern('admin:transporters-with-vehicles:*')
    logger.info('ADMIN CACHE INVALIDATION', {
      patterns: [
        'admin:dashboard-stats:*',
        'admin:analytics:*',
        'admin:transporters:*',
        'admin:transporters-with-vehicles:*'
      ]
    })
    logger.info(`PROFILE CACHE REMOVE: ${profileCacheKey}`)

    return res.status(200).json({
      success: true,
      message: 'PIN set successfully',
      data: {
        hasPinSet: true
      }
    })
  } catch (error) {
    next(error)
  }
}

/**
 * Get transporter dashboard stats
 * GET /api/transporters/dashboard
 */
const getDashboard = async (req, res, next) => {
  try {
    const transporterId = req.user.id

    // Redis cache key
    const cacheKey = `transporter:dashboard:${transporterId}`

    // 1. Check Redis first
    const cachedDashboard = await getCache(cacheKey)

    if (cachedDashboard !== null) {
      logger.info('DASHBOARD CACHE HIT', { cacheKey })
      return res.status(200).json(cachedDashboard)
    }

    // 2. Redis MISS -> calculate dashboard from MongoDB
    logger.info('DASHBOARD CACHE MISS', { cacheKey })
    logger.info('DASHBOARD DB QUERY', { transporterId })

    // Get today's date range
    const today = new Date()
    today.setHours(0, 0, 0, 0)

    const tomorrow = new Date(today)
    tomorrow.setDate(tomorrow.getDate() + 1)

    // Parallel queries for dashboard stats
    const [
      totalVehicles,
      activeTripsCount,
      queuedTripsCount,
      pendingPODCount,
      todaysTripsCount,
      totalDrivers
    ] = await Promise.all([
      Vehicle.countDocuments({
        transporterId,
        status: 'active'
      }),

      Trip.countDocuments({
        transporterId,
        status: {
          $in: [TRIP_STATUS.ACTIVE, TRIP_STATUS.PAUSED]
        }
      }),

      Trip.countDocuments({
        transporterId,
        status: TRIP_STATUS.PLANNED
      }),

      Trip.countDocuments({
        transporterId,
        status: TRIP_STATUS.POD_PENDING
      }),

      Trip.countDocuments({
        transporterId,
        status: {
          $ne: TRIP_STATUS.DRAFT
        },
        createdAt: {
          $gte: today,
          $lt: tomorrow
        }
      }),

      Driver.countDocuments({
        transporterId,
        status: 'active'
      })
    ])

    // 3. Build exactly the same response as current API
    const response = {
      success: true,
      message: 'Dashboard stats retrieved successfully',
      data: {
        dashboard: {
          totalVehicles,
          totalDrivers,
          activeTripsCount,
          queuedTripsCount,
          pendingPODCount,
          todaysTripsCount
        }
      }
    }

    // 4. Cache dashboard for 2 minutes
    const cacheSet = await setCache(cacheKey, response, 2 * 60)
    if (cacheSet) {
      logger.info('DASHBOARD CACHE SET', { cacheKey, ttlSeconds: 120 })
    } else {
      logger.warn('DASHBOARD CACHE SET SKIPPED', {
        cacheKey,
        reason: 'Redis unavailable or SET failed'
      })
    }

    // 5. Return response
    return res.status(200).json(response)
  } catch (error) {
    next(error)
  }
}

module.exports = {
  getProfile,
  updateProfile,
  setPin,
  getDashboard
}
