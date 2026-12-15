import CertificateRequest from '../models/CertificateRequest.js';
import Student from '../models/Student.js';
import Course from '../models/Course.js';
import { sendError } from '../utils/crud.js';

export async function createCertificateRequest(req, res) {
  try {
    const { type, purpose } = req.body;
    if (!type) return res.status(400).json({ message: 'Certificate type is required' });
    const student = await Student.findOne({ rollno: req.user.identifier })
      .select('name courseId semesterId -_id')
      .lean();
    const doc = await CertificateRequest.create({
      rollno: req.user.identifier,
      studentName: student?.name || req.user.name,
      courseId: student?.courseId || '',
      semesterId: student?.semesterId || '',
      type,
      purpose: String(purpose || '').trim()
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not submit certificate request');
  }
}

export async function listCertificateRequests(req, res) {
  try {
    const query = {};
    if (req.user.role === 'student') query.rollno = req.user.identifier;
    else if (req.user.role === 'hod') query.courseId = req.user.departmentId;
    else if (req.user.role === 'dean') {
      const departments = await Course.find({ schoolId: req.user.schoolId }).select('courseId -_id').lean();
      query.courseId = { $in: departments.map((d) => d.courseId) };
    }
    if (req.query.status) query.status = req.query.status;
    res.json(await CertificateRequest.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch certificate requests');
  }
}

export async function reviewCertificateRequest(req, res) {
  try {
    const { status, remark } = req.body;
    if (!['Approved', 'Rejected', 'Issued'].includes(status)) {
      return res.status(400).json({ message: 'Invalid status' });
    }
    const doc = await CertificateRequest.findById(req.params.id).lean();
    if (!doc) return res.status(404).json({ message: 'Request not found' });
    if (req.user.role === 'hod' && doc.courseId !== req.user.departmentId) {
      return res.status(404).json({ message: 'Request not found' });
    }
    if (req.user.role === 'dean') {
      const course = await Course.findOne({ courseId: doc.courseId, schoolId: req.user.schoolId })
        .select('courseId -_id').lean();
      if (!course) return res.status(404).json({ message: 'Request not found' });
    }
    const data = { status, remark: remark || '', reviewedBy: req.user.identifier, reviewedAt: new Date() };
    if (status === 'Issued') data.issuedAt = new Date();
    const updated = await CertificateRequest.findByIdAndUpdate(req.params.id, data, {
      new: true,
      runValidators: true
    }).lean();
    res.json(updated);
  } catch (error) {
    sendError(res, error, 'Could not review certificate request');
  }
}

const esc = (value) => String(value || '').replace(/[&<>"]/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'
}[c]));

export async function printCertificate(req, res) {
  try {
    const doc = await CertificateRequest.findById(req.params.id).lean();
    if (!doc) return res.status(404).send('Request not found');
    if (req.user.role === 'student' && doc.rollno !== req.user.identifier) {
      return res.status(403).send('Not your certificate');
    }
    if (req.user.role === 'hod' && doc.courseId !== req.user.departmentId) {
      return res.status(404).send('Request not found');
    }
    if (req.user.role === 'dean' && !await Course.exists({
      courseId: doc.courseId, schoolId: req.user.schoolId
    })) {
      return res.status(404).send('Request not found');
    }
    if (!['Approved', 'Issued'].includes(doc.status)) {
      return res.status(400).send('Certificate is not approved yet');
    }
    const body = {
      Bonafide: `${doc.studentName} is a bonafide student of this department, enrolled in ${doc.courseId}, semester ${doc.semesterId}, during the academic session.`,
      'Transfer Certificate': `${doc.studentName} is hereby transferred from this department after completing the prescribed course of study.`,
      'Migration Certificate': `${doc.studentName} is eligible for a migration certificate to continue studies at another university.`,
      'Character Certificate': `${doc.studentName} has maintained good conduct and character during the period of study in this department.`
    }[doc.type] || '';
    res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(doc.type)}</title>
<style>body{font-family:Georgia,serif;margin:60px;color:#222}.wrap{border:8px double #333;padding:50px;text-align:center}h1{letter-spacing:3px}h2{margin-top:0}p{font-size:17px;line-height:1.9;text-align:justify}.sig{margin-top:70px;display:flex;justify-content:space-between;font-size:15px}</style>
</head><body><div class="wrap"><h2>DEPARTMENT OF MANAGEMENT</h2><h1>${esc(doc.type.toUpperCase())}</h1><p>This is to certify that</p><h3>${esc(doc.studentName)}</h3><p>Roll number ${esc(doc.rollno)}</p><p>${esc(body)}</p><p>Issued on ${doc.issuedAt ? new Date(doc.issuedAt).toLocaleDateString() : new Date().toLocaleDateString()}</p><div class="sig"><span>Student signature</span><span>Head of Department</span></div></div></body></html>`);
  } catch (error) {
    sendError(res, error, 'Could not generate certificate');
  }
}
