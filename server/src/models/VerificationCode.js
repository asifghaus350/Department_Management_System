import mongoose from 'mongoose';

// One-time codes used to verify a new mobile number or alternate email
// before it is saved on the account. Expired codes are removed by a TTL index.
const verificationCodeSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true },
    role: { type: String, required: true },
    field: { type: String, enum: ['phone', 'alternateEmail'], required: true },
    target: { type: String, required: true, trim: true },
    codeHash: { type: String, required: true },
    attempts: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true }
  },
  { timestamps: true }
);

verificationCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
verificationCodeSchema.index({ userId: 1, role: 1, field: 1 });

export default mongoose.model('VerificationCode', verificationCodeSchema);
