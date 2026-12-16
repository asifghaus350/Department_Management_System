import Setting from '../models/Setting.js';

export async function getSettings() {
  let doc = await Setting.findOne({ key: 'global' }).lean();
  if (!doc) doc = (await Setting.create({ key: 'global' })).toObject();
  return doc;
}

const EDITABLE = [
  'minAttendance', 'attendanceLockDays', 'odCountsAsPresent', 'leaveExcludedFromAttendance', 'admitRequireFees', 'admitRequireAttendance',
  'admitReleaseDate', 'examTitle', 'institutionName', 'feePaymentInfo', 'examRegistrationEnabled', 'services'
];
export { EDITABLE };

export async function updateSettings(body) {
  const patch = Object.fromEntries(Object.entries(body).filter(([k]) => EDITABLE.includes(k)));
  if (patch.admitReleaseDate === '') patch.admitReleaseDate = null;
  return Setting.findOneAndUpdate({ key: 'global' }, { $set: patch }, {
    new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true
  }).lean();
}
