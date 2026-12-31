import fs from 'node:fs';
import path from 'node:path';
import { uploadDir } from '../config/upload.js';

// Put this before the upload middleware on a route. If the request ends in an
// error (4xx/5xx), the files multer already saved are deleted, so refused
// requests do not leave orphan files on disk. Successful requests keep them.
export function discardUploadOnFailure(req, res, next) {
  res.on('finish', () => {
    if (res.statusCode < 400) return;
    const files = [req.file, ...Object.values(req.files || {}).flat()].filter(Boolean);
    for (const file of files) {
      if (file.filename) fs.unlink(path.join(uploadDir, file.filename), () => {});
    }
  });
  next();
}
