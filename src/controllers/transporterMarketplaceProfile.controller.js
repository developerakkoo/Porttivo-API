const mongoose = require('mongoose')
const {
  getMarketplaceTransporterProfile
} = require('../services/transporterMarketplaceProfile.service')
const {
  MARKETPLACE_TRANSPORTER_PROFILE_TTL,
  marketplaceTransporterProfileKey,
  getMarketplaceCache,
  setMarketplaceCache
} = require('../utils/marketplaceCache')

/**
 * Get transporter public marketplace profile
 * GET /api/transporters/:transporterId/marketplace-profile
 */
const getMarketplaceProfile = async (req, res, next) => {
  try {
    const { transporterId } = req.params

    if (!transporterId || !mongoose.Types.ObjectId.isValid(transporterId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid transporter ID format'
      })
    }

    const cacheKey = marketplaceTransporterProfileKey(transporterId)
    const cachedResponse = await getMarketplaceCache(cacheKey)
    if (cachedResponse) {
      return res.status(200).json(cachedResponse)
    }

    const profile = await getMarketplaceTransporterProfile(transporterId)
    if (!profile) {
      return res.status(404).json({
        success: false,
        message: 'Transporter not found'
      })
    }

    if (profile.status === 'blocked' || profile.status === 'disabled') {
      return res.status(404).json({
        success: false,
        message: 'Transporter is not available on marketplace'
      })
    }

    const response = {
      success: true,
      message: 'Marketplace transporter profile retrieved successfully',
      data: {
        profile
      }
    }

    await setMarketplaceCache(cacheKey, response, MARKETPLACE_TRANSPORTER_PROFILE_TTL)

    return res.status(200).json(response)
  } catch (error) {
    next(error)
  }
}

module.exports = {
  getMarketplaceProfile
}

