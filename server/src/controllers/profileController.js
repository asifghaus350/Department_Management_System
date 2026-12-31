import Admin from '../models/Admin.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import Course from '../models/Course.js';
import Semester from '../models/Semester.js';
import School from '../models/School.js';
import ProfileChangeRequest from '../models/ProfileChangeRequest.js';
import VerificationCode from '../models/VerificationCode.js';
import { sendError } from '../utils/crud.js';
import { uploadImage } from '../config/upload.js';
import {
  CODE_TTL_MINUTES, MAX_ATTEMPTS, makeCode, hashCode, deliveryMode, deliverCode
} from '../utils/verification.js';

const MODELS = { admin: Admin, student: Student, faculty: Faculty, hod: Hod, dean: Dean };

// Fields a user may change directly. Institutional email, name, DOB,
// roll/faculty IDs, course, semester, department and salary are excluded.
// Students: mobile number and alternate email change only after a one-time
// code check (VERIFIED_EDIT); official name, DOB and ID photo need approval.
const DIRECT_EDIT = {
  student: ['address', 'emergencyContactName', 'emergencyContactPhone'],
  faculty: ['phone', 'address', 'alternateEmail', 'emergencyContactName', 'emergencyContactPhone', 'photo', 'researchInterest', 'officeHours', 'cabin'],
  hod: ['phone', 'address', 'photo'],
  dean: ['phone', 'address', 'photo'],
  admin: ['phone', 'photo']
};

const VERIFIED_EDIT = { student: ['phone', 'alternateEmail'] };
const REQUESTABLE_STUDENT = ['name', 'dob', 'photo', 'academicRecord'];
const NOTIFICATION_PREFS = ['announcements', 'academics', 'exams', 'fees', 'requests', 'email', 'sms'];
const PREF_DEFAULTS = {
  announcements: true, academics: true, exams: true, fees: true, requests: true, email: false, sms: false
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9]{10,13}$/;

async function studentProfile(doc) {
  const [course, semester, pending] = await Promise.all([
    doc.courseId ? Course.findOne({ courseId: doc.courseId }).select('name courseType schoolId -_id').lean() : null,
    doc.semesterId ? Semester.findOne({ semesterId: doc.semesterId }).select('name session -_id').lean() : null,
    ProfileChangeRequest.find({ userId: doc._id, role: 'student', status: 'pending' }).select('field -_id').lean()
  ]);
  const schoolId = doc.schoolId || course?.schoolId || '';
  const school = schoolId ? await School.findOne({ schoolId }).select('name -_id').lean() : null;

  return {
    ...doc,
    enrolmentStatus: doc.enrolmentStatus || 'Active',
    notificationPrefs: { ...PREF_DEFAULTS, ...(doc.notificationPrefs || {}) },
    academic: {
      programme: course?.courseType || '',
      department: course?.name || doc.courseId || '',
      school: school?.name || '',
      semester: semester?.name || doc.semesterId || '',
      academicYear: doc.academicYear || semester?.session || doc.session || ''
    },
    editableFields: DIRECT_EDIT.student,
    verifiedFields: VERIFIED_EDIT.student,
    requestableFields: REQUESTABLE_STUDENT,
    pendingFields: pending.map((p) => p.field),
    verificationMode: deliveryMode()
  };
}

// The account a login belongs to (B13). A faculty member acting as HOD has
// role "hod" but their profile and password live on the Faculty account.
const accountRole = (req) => req.user.loginRole || req.user.role;

export async function getProfile(req, res) {
  try {
    const Model = MODELS[accountRole(req)];
    const doc = await Model.findById(req.user.id).select('-password').lean();
    if (!doc) return res.status(404).json({ message: 'Profile not found' });
    if (accountRole(req) === 'student') return res.json(await studentProfile(doc));
    res.json({ ...doc, editableFields: DIRECT_EDIT[accountRole(req)] || [] });
  } catch (error) {
    sendError(res, error, 'Could not fetch profile');
  }
}

export async function updateProfile(req, res) {
  try {
    const allowed = DIRECT_EDIT[accountRole(req)] || [];
    const data = {};
    for (const field of allowed) {
      if (req.body[field] === undefined) continue;
      // Profile fields are plain text. An object or array would fail the
      // database cast and answer 500, so it is refused here.
      if (req.body[field] !== null && typeof req.body[field] === 'object') {
        return res.status(400).json({ message: `${field} must be text` });
      }
      const value = typeof req.body[field] === 'string' ? req.body[field].trim() : req.body[field];
      if (typeof value === 'string' && value.length > (field === 'photo' ? 2048 : 300)) {
        return res.status(400).json({ message: `${field} is too long` });
      }
      if (field === 'alternateEmail' && value && !EMAIL_RE.test(value)) {
        return res.status(400).json({ message: 'Invalid alternate email address' });
      }
      if (field === 'photo' && value && !/^https?:\/\//i.test(value) && !value.startsWith('data:image/') && !value.startsWith('/uploads/')) {
        return res.status(400).json({ message: 'Photo must be an image URL' });
      }
      data[field] = value;
    }
    if (!Object.keys(data).length) {
      return res.status(400).json({ message: 'No editable fields were provided' });
    }
    if (data.emergencyContactPhone && !PHONE_RE.test(String(data.emergencyContactPhone).replace(/[\s-]/g, ''))) {
      return res.status(400).json({ message: 'Enter a valid emergency contact number' });
    }

    const Model = MODELS[accountRole(req)];
    const doc = await Model.findByIdAndUpdate(req.user.id, data, {
      new: true,
      runValidators: true
    }).select('-password').lean();
    if (!doc) return res.status(404).json({ message: 'Profile not found' });
    if (accountRole(req) === 'student') return res.json(await studentProfile(doc));
    res.json({ ...doc, role: req.user.role, identifier: req.user.identifier, editableFields: allowed });
  } catch (error) {
    sendError(res, error, 'Could not update profile');
  }
}

export const uploadPhoto = [
  uploadImage.single('photo'),
  async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ message: 'Please choose an image file' });
      if (accountRole(req) === 'student') {
        // The student photo is printed on ID and admit cards, so it changes only by approval.
        return res.status(403).json({
          message: 'Your photo is an official record. Submit a photo correction request instead.'
        });
      }
      const Model = MODELS[accountRole(req)];
      const photo = `/uploads/${req.file.filename}`;
      const doc = await Model.findByIdAndUpdate(req.user.id, { photo }, {
        new: true,
        runValidators: true
      }).select('-password').lean();
      if (!doc) return res.status(404).json({ message: 'Profile not found' });
      res.json({ ...doc, photo, message: 'Profile photo updated' });
    } catch (error) {
      sendError(res, error, 'Could not upload photo');
    }
  }
];

export async function updatePreferences(req, res) {
  try {
    const prefs = {};
    for (const key of NOTIFICATION_PREFS) {
      if (typeof req.body?.[key] === 'boolean') prefs[`notificationPrefs.${key}`] = req.body[key];
    }
    if (!Object.keys(prefs).length) return res.status(400).json({ message: 'No preferences were provided' });
    const doc = await Student.findByIdAndUpdate(req.user.id, { $set: prefs }, { new: true })
      .select('-password').lean();
    if (!doc) return res.status(404).json({ message: 'Profile not found' });
    res.json(await studentProfile(doc));
  } catch (error) {
    sendError(res, error, 'Could not save preferences');
  }
}

function normaliseContact(field, raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (field === 'phone') {
    const phone = value.replace(/[\s-]/g, '');
    return PHONE_RE.test(phone) ? phone : null;
  }
  const email = value.toLowerCase();
  return EMAIL_RE.test(email) ? email : null;
}

// Step 1: send a one-time code to the new mobile number / alternate email.
export async function startVerification(req, res) {
  try {
    const { field } = req.body || {};
    if (!VERIFIED_EDIT.student.includes(field)) {
      return res.status(400).json({ message: 'This field cannot be verified' });
    }
    const target = normaliseContact(field, req.body.value);
    if (!target) {
      return res.status(400).json({
        message: field === 'phone' ? 'Enter a valid mobile number' : 'Enter a valid email address'
      });
    }
    const mode = deliveryMode();
    if (mode === 'unavailable') {
      return res.status(503).json({
        message: 'Verification service is not configured. Please contact the department office.'
      });
    }

    const recent = await VerificationCode.findOne({ userId: req.user.id, role: 'student', field })
      .sort({ createdAt: -1 }).lean();
    if (recent && Date.now() - new Date(recent.createdAt).getTime() < 30 * 1000) {
      return res.status(429).json({ message: 'Please wait 30 seconds before requesting another code' });
    }

    const code = makeCode();
    await VerificationCode.deleteMany({ userId: req.user.id, role: 'student', field });
    await VerificationCode.create({
      userId: req.user.id,
      role: 'student',
      field,
      target,
      codeHash: hashCode(code),
      expiresAt: new Date(Date.now() + CODE_TTL_MINUTES * 60 * 1000)
    });
    let channel;
    try {
      ({ channel } = await deliverCode(field, target, code));
    } catch (error) {
      // Not delivered: drop the code so it cannot be used or count as sent.
      await VerificationCode.deleteMany({ userId: req.user.id, role: 'student', field });
      console.error('Verification code could not be sent:', error.message);
      return res.status(503).json({ message: 'The verification code could not be sent. Please try again later.' });
    }
    res.json({
      message: `A ${CODE_TTL_MINUTES}-minute verification code was sent by ${channel} to ${target}`,
      target,
      ...(mode === 'development' ? { devCode: code } : {})
    });
  } catch (error) {
    sendError(res, error, 'Could not send verification code');
  }
}

// Step 2: the new value is saved only after the code matches.
export async function confirmVerification(req, res) {
  try {
    const { field, code } = req.body || {};
    if (!VERIFIED_EDIT.student.includes(field)) {
      return res.status(400).json({ message: 'This field cannot be verified' });
    }
    const pending = await VerificationCode.findOne({ userId: req.user.id, role: 'student', field });
    if (!pending || pending.expiresAt < new Date()) {
      return res.status(400).json({ message: 'Code expired. Please request a new one.' });
    }
    // Each try takes one attempt atomically before the code is compared (B21),
    // so parallel guesses cannot get past the limit.
    const reserved = await VerificationCode.findOneAndUpdate(
      { _id: pending._id, attempts: { $lt: MAX_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { new: true }
    );
    if (!reserved) {
      // Keep exhausted codes until expiry or replacement so concurrent and
      // subsequent attempts consistently receive the rate-limit response.
      return res.status(429).json({ message: 'Too many wrong attempts. Please request a new code.' });
    }
    if (typeof code !== 'string' && typeof code !== 'number') return res.status(400).json({ message: 'Incorrect verification code' });
    if (hashCode(String(code).trim()) !== pending.codeHash) {
      return res.status(400).json({ message: 'Incorrect verification code' });
    }

    const stamp = field === 'phone' ? 'phoneVerifiedAt' : 'alternateEmailVerifiedAt';
    const doc = await Student.findByIdAndUpdate(
      req.user.id,
      { $set: { [field]: pending.target, [stamp]: new Date() } },
      { new: true, runValidators: true }
    ).select('-password').lean();
    await pending.deleteOne();
    if (!doc) return res.status(404).json({ message: 'Profile not found' });
    res.json({
      ...(await studentProfile(doc)),
      message: field === 'phone' ? 'Mobile number verified and saved' : 'Alternate email verified and saved'
    });
  } catch (error) {
    sendError(res, error, 'Could not verify code');
  }
}
