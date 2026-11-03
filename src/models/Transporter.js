const mongoose = require('mongoose')
const { validateMobile, validateEmail } = require('../utils/validation')
const {
  OPERATING_COUNTRIES,
  DEFAULT_OPERATING_COUNTRY
} = require('../constants/operatingCountries')
const bcrypt = require('bcryptjs')

const transporterSchema = new mongoose.Schema(
  {
    mobile: {
      type: String,
      required: [true, 'Mobile number is required'],
      unique: true,
      index: true,
      trim: true,
      validate: {
        validator: function (v) {
          return validateMobile(v)
        },
        message: 'Mobile number must be 10 digits'
      }
    },
    name: {
      type: String,
      trim: true
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      validate: {
        validator: function (v) {
          if (v == null || v === '') return true
          return validateEmail(v)
        },
        message: 'Please provide a valid email'
      }
    },
    company: {
      type: String,
      trim: true
    },
    profileImage: {
      type: String,
      trim: true,
      default: null
    },
    about: {
      type: String,
      trim: true,
      default: null,
      maxlength: [1000, 'About section must be 1000 characters or fewer']
    },
    baseLocation: {
      type: String,
      trim: true,
      default: null
    },
    gstNumber: {
      type: String,
      trim: true,
      uppercase: true,
      default: null
    },
    gstVerification: {
      status: {
        type: String,
        enum: ['unverified', 'pending', 'verified', 'rejected'],
        default: 'unverified'
      },
      verifiedAt: {
        type: Date,
        default: null
      }
    },
    operatingCountry: {
      type: String,
      trim: true,
      uppercase: true,
      default: DEFAULT_OPERATING_COUNTRY,
      enum: {
        values: OPERATING_COUNTRIES,
        message: 'Operating country must be a supported ISO country code'
      }
    },
    pin: {
      type: String,
      select: false // Don't return PIN by default
    },
    hasAccess: {
      type: Boolean,
      default: true
    },
    status: {
      type: String,
      enum: ['active', 'inactive', 'blocked', 'pending'],
      default: 'active'
    },
    walletBalance: {
      type: Number,
      default: 0
    },
    // Aggregate rating shown on marketplace quote cards. Null until rated.
    rating: {
      type: Number,
      default: null,
      min: 0,
      max: 5
    },
    ratingCount: {
      type: Number,
      default: 0,
      min: 0
    },
    kyc: {
      status: {
        type: String,
        enum: ['pending', 'completed', 'rejected'],
        default: 'pending',
        index: true
      },
      isCompleted: {
        type: Boolean,
        default: false,
        index: true
      },
      panNumber: {
        type: String,
        trim: true,
        uppercase: true,
        default: null
      },
      panImagePath: {
        type: String,
        trim: true,
        default: null
      },
      panImage: {
        type: String,
        trim: true,
        default: null
      },
      panUploadedAt: {
        type: Date,
        default: null
      },
      aadhaarNumber: {
        type: String,
        trim: true,
        default: null
      },
      aadhaarImagePath: {
        type: String,
        trim: true,
        default: null
      },
      aadhaarImage: {
        type: String,
        trim: true,
        default: null
      },
      aadhaarBackImagePath: {
        type: String,
        trim: true,
        default: null
      },
      aadhaarBackImage: {
        type: String,
        trim: true,
        default: null
      },
      aadhaarUploadedAt: {
        type: Date,
        default: null
      },
      bankDetails: {
        isAdded: {
          type: Boolean,
          default: false
        },
        accountHolderName: {
          type: String,
          trim: true,
          default: null
        },
        bankAccountLast4: {
          type: String,
          trim: true,
          default: null
        },
        ifscCode: {
          type: String,
          trim: true,
          uppercase: true,
          default: null
        },
        bankName: {
          type: String,
          trim: true,
          default: null
        },
        source: {
          type: String,
          trim: true,
          default: null
        },
        accountNumber: {
          type: String,
          trim: true,
          default: null
        }
      },
      submittedAt: {
        type: Date,
        default: null
      },
      updatedAt: {
        type: Date,
        default: null
      },
      adminReviewed: {
        type: Boolean,
        default: false
      },
      adminReviewedAt: {
        type: Date,
        default: null
      },
      adminNotes: {
        type: String,
        trim: true,
        default: null
      }
    },
    cashfreeBeneId: {
      type: String,
      trim: true,
      default: null,
      index: true
    },
    cashfreeBeneficiary: {
      beneId: {
        type: String,
        trim: true,
        default: null
      },
      name: {
        type: String,
        trim: true,
        default: null
      },
      email: {
        type: String,
        trim: true,
        lowercase: true,
        default: null
      },
      phone: {
        type: String,
        trim: true,
        default: null
      },
      status: {
        type: String,
        trim: true,
        default: null
      },
      // Full bank account and IFSC are stored at Cashfree only, never here.
      bankAccountLast4: {
        type: String,
        trim: true,
        default: null
      },
      address: {
        type: mongoose.Schema.Types.Mixed,
        default: {}
      },
      verification: {
        type: mongoose.Schema.Types.Mixed,
        default: {}
      },
      providerResponse: {
        type: mongoose.Schema.Types.Mixed,
        default: {}
      },
      removalResponse: {
        type: mongoose.Schema.Types.Mixed,
        default: {}
      },
      verifiedAt: {
        type: Date,
        default: null
      },
      deletedAt: {
        type: Date,
        default: null
      },
      createdAt: {
        type: Date,
        default: null
      },
      updatedAt: {
        type: Date,
        default: null
      }
    },
    razorpayBeneficiary: {
      contactId: {
        type: String,
        trim: true,
        default: null
      },
      fundAccountId: {
        type: String,
        trim: true,
        default: null
      },
      status: {
        type: String,
        trim: true,
        default: null
      },
      bankAccountLast4: {
        type: String,
        trim: true,
        default: null
      },
      accountType: {
        type: String,
        trim: true,
        default: 'bank_account'
      },
      referenceId: {
        type: String,
        trim: true,
        default: null
      },
      providerResponse: {
        type: mongoose.Schema.Types.Mixed,
        default: {}
      },
      verifiedAt: {
        type: Date,
        default: null
      },
      createdAt: {
        type: Date,
        default: null
      },
      updatedAt: {
        type: Date,
        default: null
      }
    },
    razorpayRouteAccountId: {
      type: String,
      trim: true,
      default: null,
      index: true
    }
  },
  {
    timestamps: true
  }
)

// Hash PIN before saving
transporterSchema.pre('save', async function () {
  if (!this.isModified('pin') || !this.pin) {
    return
  }

  try {
    const salt = await bcrypt.genSalt(10)
    this.pin = await bcrypt.hash(this.pin, salt)
  } catch (error) {
    throw error
  }
})

// Method to compare PIN
transporterSchema.methods.comparePin = async function (candidatePin) {
  if (!this.pin) {
    return false
  }
  return await bcrypt.compare(candidatePin, this.pin)
}

// Method to check if PIN is set
transporterSchema.methods.hasPinSet = function () {
  return !!this.pin
}

// Method to check if KYC is completed
transporterSchema.methods.isKycComplete = function () {
  return this.kyc?.status === 'completed' || this.kyc?.isCompleted === true
}

module.exports = mongoose.model('Transporter', transporterSchema)
