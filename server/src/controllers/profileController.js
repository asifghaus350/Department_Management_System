import Admin from '../models/Admin.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import { sendError } from '../utils/crud.js';
import { uploadImage } from '../config/upload.js';

const MODELS = { admin: Admin, student: Student, faculty: Faculty, hod: Hod, dean: Dean };

// Fields a user may change directly. Institutional email, name, DOB,
// roll/faculty IDs, course, semester, department and salary are excluded.
const DIRECT_EDIT = {
  student: ['phone', 'address', 'alternateEmail', 'emergencyContactName', 'emergencyContactPhone', 'photo'],
  faculty: ['phone', 'address', 'alternateEmail', 'emergencyContactName', 'emergencyContactPhone', 'photo', 'researchInterest', 'officeHours', 'cabin'],
  hod: ['phone', 'address', 'photo'],
  dean: ['phone', 'address', 'photo'],
  admin: ['phone', 'photo']
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function getProfile(req, res) {
  try {
    const Model = MODELS[req.user.role];
    const doc = await Model.findById(req.user.id).select('-password').lean();
    if (!doc) return res.status(404).json({ message: 'Profile not found' });
    res.json({ ...doc, editableFields: DIRECT_EDIT[req.user.role] || [] });
  } catch (error) {
    sendError(res, error, 'Could not fetch profile');
  }
}

export async function updateProfile(req, res) {
  try {
    const allowed = DIRECT_EDIT[req.user.role] || [];
    const data = {};
    for (const field of allowed) {
      if (req.body[field] === undefined) continue;
      const value = typeof req.body[field] === 'string' ? req.body[field].trim() : req.body[field];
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

    const Model = MODELS[req.user.role];
    const doc = await Model.findByIdAndUpdate(req.user.id, data, {
      new: true,
      runValidators: true
    }).select('-password').lean();
    if (!doc) return res.status(404).json({ message: 'Profile not found' });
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
      const Model = MODELS[req.user.role];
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
