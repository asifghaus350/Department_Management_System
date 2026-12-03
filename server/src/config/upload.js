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
  else cb(Object.assign(new Error('Only image files are allowed for a profile photo'), { status: 400 }));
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

// Supporting documents for correction requests (ID proof, certificates).
const DOCUMENT_TYPES = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png'
};

const documentFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname).toLowerCase();
  if (DOCUMENT_TYPES[ext] && (file.fieldname !== 'photo' || file.mimetype.startsWith('image/'))) cb(null, true);
  else cb(Object.assign(new Error('Only PDF, JPG or PNG files are allowed'), { status: 400 }));
};

export const uploadDocuments = multer({
  storage,
  fileFilter: documentFilter,
  limits: { fileSize: 5 * 1024 * 1024, files: 4 }
});
