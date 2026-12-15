import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { serveUpload } from './controllers/fileController.js';
import routes from './routes/index.js';
import { synchronizationMiddleware } from './realtime/index.js';

dotenv.config();

const app = express();

app.use(
  cors({
    origin: process.env.CLIENT_URL ? process.env.CLIENT_URL.split(',') : true
  })
);
// rawBody is kept for webhook signature checks (payment gateway).
app.use(express.json({ limit: '10mb', verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: true }));
app.use(synchronizationMiddleware);

// Uploaded files are private: every request is authenticated and checked
// against the record that owns the file (see fileController).
app.get('/uploads/:file', serveUpload);

app.get('/api/health', (req, res) => res.json({ status: 'ok', service: 'dms-api' }));
app.use('/api', routes);

app.use((req, res) => res.status(404).json({ message: 'Route not found' }));

app.use((error, req, res, next) => {
  if (error?.name === 'MulterError') {
    const message = error.code === 'LIMIT_FILE_SIZE' ? 'File is too large' : 'File upload failed';
    return res.status(400).json({ message });
  }
  if (error?.status && error.status < 500) {
    return res.status(error.status).json({ message: error.message });
  }
  console.error(error);
  res.status(500).json({ message: 'Something went wrong' });
});

export default app;
