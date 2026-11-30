import multer from 'multer';
import fs from 'fs';
import path from 'path';

export const uploadDir = path.join(process.cwd(), 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const safe = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${Math.round(Math.random() * 1e6)}-${safe}`);
  }
});

const imageFilter = (req, file, cb) => {
  if (file.mimetype.startsWith('image/')) cb(null, true);
  else cb(new Error('Only image files are allowed for a profile photo'));
};

const assignmentFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname).toLowerCase();
  const ok = ['.pdf', '.doc', '.docx', '.txt', '.png', '.jpg', '.jpeg', '.zip'].includes(ext);
  cb(null, ok);
};

export const uploadImage = multer({
  storage,
  fileFilter: imageFilter,
  limits: { fileSize: 5 * 1024 * 1024 }
});

export const uploadAssignment = multer({
  storage,
  fileFilter: assignmentFilter,
  limits: { fileSize: 15 * 1024 * 1024 }
});

// Notes / study material accepts the same document formats as assignments.
export const uploadMaterial = uploadAssignment;
