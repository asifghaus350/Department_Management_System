import mongoose from 'mongoose';

const transportPassSchema = new mongoose.Schema(
  {
    // Owning college. Records written before this field existed have none
    // and count as MAIN (collegeIdQuery matches '', null and missing).
    collegeId: { type: String, trim: true, default: 'MAIN', index: true },
    memberId: { type: String, required: true, trim: true },
    memberName: { type: String, trim: true },
    memberRole: { type: String, enum: ['student', 'faculty'], required: true },
    busNo: { type: String, required: true, trim: true },
    routeName: { type: String, trim: true },
    startDate: { type: Date, default: Date.now },
    endDate: { type: Date, required: true },
    fee: { type: Number, default: 0 },
    // A request starts Pending; the transport office activates or rejects it.
    status: { type: String, enum: ['Pending', 'Active', 'Expired', 'Rejected'], default: 'Pending' },
    decidedBy: { type: String, trim: true, default: '' },
    decidedAt: { type: Date, default: null },
    remark: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

transportPassSchema.index({ memberId: 1, status: 1 });
// At most one Pending request per member, even under concurrent submissions.
transportPassSchema.index({ memberId: 1 }, { unique: true, partialFilterExpression: { status: 'Pending' }, name: 'one_pending_pass_per_member' });

export default mongoose.model('TransportPass', transportPassSchema);
