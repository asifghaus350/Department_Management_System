import { Router } from 'express';
import { protect, requireRole, preferRole } from '../middleware/auth.js';
import { requireDesignated } from '../middleware/designated.js';
import { getSettings } from '../utils/settings.js';
import { applyScope } from '../middleware/scope.js';
import { collegeScope } from '../middleware/collegeScope.js';
import { discardUploadOnFailure } from '../middleware/discardUpload.js';
import { expireActingAssignments } from '../services/authorityLifecycle.js';
import { requireHodPermission } from '../middleware/hodAccess.js';
import { requireDeanPermission } from '../middleware/deanAccess.js';
import { requireReportAccess } from '../middleware/reportAccess.js';
import {
  listReports as listStep047Reports, getReport as getStep047Report,
  exportReportFile as exportStep047Report, auditView as step047AuditView
} from '../controllers/reportingController.js';

import { login, me, changePassword, myRoles, setActiveRole } from '../controllers/authController.js';
import {
  deanDashboard as deanSchoolDashboard, deanDepartments, deanDepartmentDetail, listSharedRequests, getSharedRequest,
  sharedRequestContext, sharedRequestOptions,
  createSharedRequest, resubmitSharedRequest, mySharedRequests, recommendSharedRequest, decideSharedRequest, listResourceRequests,
  createResourceRequest, myResourceRequests, decideResourceRequest, listBookings, createBooking,
  decideBooking, deanAcademics, listResultApprovals, decideResultApproval, listNotices, createNotice,
  permissionSettings as deanPermissions, updatePermissionSettings as updateDeanPermissions,
  auditHistory, exportReport as exportDeanReport
} from '../controllers/deanController.js';
import {
  courses, semesters, subjects, exams, listExams, listSubjects, scopeSemesters, scopeSubjects
} from '../controllers/catalogController.js';
import {
  listStudents, getStudent, createStudent, updateStudent, removeStudent,
  listFaculty, getFaculty, createFaculty, updateFaculty, removeFaculty
} from '../controllers/peopleController.js';
import { listAllotments, createAllotment, removeAllotment } from '../controllers/allotmentController.js';
import { listTimetable, listFacultyTimetable, facultyEffectiveTimetable, createSlot, removeSlot, previewConflicts } from '../controllers/timetableController.js';
import {
  listAnnouncements, listAllAnnouncements, createAnnouncement, getAnnouncement,
  updateAnnouncement, removeAnnouncement, uploadNoticeAttachment
} from '../controllers/announcementController.js';
import { getThread, replyToThread } from '../controllers/requestThreadController.js';
import {
  listAttendance, studentsForSubject, submitAttendance,
  listAllAttendance, updateAttendanceRecord, deleteAttendanceRecord,
  listAttendanceSessions as listOccurrenceSessions, getAttendanceSession, sessionHistory,
  submitSession, finalizeSession, lockSession, reopenSession, cancelSession, attendanceOccurrences,
  openSession, confirmDelivery
} from '../controllers/attendanceController.js';
import {
  listAssignments, listMasterAssignments, createAssignment, updateAssignment, removeAssignment,
  submitAssignmentFile, uploadDraftAttachment, removeDraftAttachment, assignmentReceipt,
  masterSubmissions, gradeSubmission, publishAssignmentMarks, previewAssignment, assignmentScope
} from '../controllers/assignmentController.js';
import {
  studentRequestCorrection, facultyVerifyCorrection, facultyRequestCorrection, withdrawCorrection,
  hodReviewCorrection, adminReviewCorrection, listAdminCorrections, resubmitCorrection
} from '../controllers/attendanceCorrectionController.js';
import {
  adminDashboard, facultyDashboard, hodDashboard, deanDashboard
} from '../controllers/dashboardController.js';
import {
  hods, deans, examCells, createHod, updateHod, createDean, updateDean,
  createExamCell, updateExamCell, listDepartments, changeHod, approvalRules
} from '../controllers/managementController.js';
import {
  listNotifications, createNotification, markRead, removeNotification
} from '../controllers/notificationController.js';
import { listEvents, createEvent, updateEvent, removeEvent } from '../controllers/eventController.js';
import { createLeave, listLeaves, reviewLeave, withdrawLeave } from '../controllers/leaveController.js';
import { attendanceReport, shortageReport } from '../controllers/reportController.js';
import {
  mySubjects, myAttendance, myTimetable, myRequests, myElectives, chooseElective, withdrawElective
} from '../controllers/studentPortalController.js';
import { studentDashboard } from '../controllers/studentDashboardController.js';
import {
  listTimetableChanges, saveTimetableChange, removeTimetableChange,
  listElectiveRegistrations, reviewElectiveRegistration, saveElectiveWindow
} from '../controllers/academicsAdminController.js';
import {
  createChange, correctChange, submitChange, reviewChange, assignChangeSubstitute,
  respondSubstitute, withdrawChange, reverseChange, previewChange,
  listChangeRequests, getChangeRequest, listStudentChanges, listSubstituteCandidates
} from '../controllers/timetableChangeController.js';
import {
  listStructures, saveStructure, removeStructure, feeStatusList, studentFeeAccount, recordPayment,
  removePayment, sendReminders, myFees, receipt, createOnlineOrder, verifyOnlinePayment,
  refreshPayment, razorpayWebhook, reportOfflinePayment, verificationQueue, verifyPayment,
  createAdjustment, cancelAdjustment, createComplaint as createFeeComplaint, listComplaints as listFeeComplaints, respondComplaint as respondFeeComplaint
} from '../controllers/feeController.js';
import {
  getScheme, saveScheme, resultOverview, publishResults, facultyMarkSubjects, getMarkSheet,
  saveMarkSheet, unlockMarkSheet, myResults, resultMarksheetPdf
} from '../controllers/resultController.js';
import {
  enterExternalMarks, finalizeResults, applyRevaluation, listRevaluationRequests, reviewRevaluation
} from '../controllers/resultController.js';
import {
  getAdmitSettings, saveAdmitSettings, eligibilityList, addOverride, removeOverride, myAdmitCard
} from '../controllers/admitController.js';
import {
  examOptions, examOverview, submitRegistration, raiseAdmitCorrection, listAdmitCorrections
} from '../controllers/studentExamController.js';
import {
  listSessions as listExamSessions, saveSession as saveExamSession, removeSession as removeExamSession,
  listSchedule, savePaper, removePaper, registrationList, reviewRegistration,
  admitQueue, issueAdmit, reissueAdmit, holdAdmit, admitCardPdf,
  correctionList as examCorrectionList, reviewCorrection as examReviewCorrection
} from '../controllers/examCellController.js';
import { uploadDocuments } from '../config/upload.js';
import {
  getProfile, updateProfile, uploadPhoto, updatePreferences, startVerification, confirmVerification
} from '../controllers/profileController.js';
import { listMaterials, createMaterial, removeMaterial, publishMaterial, materialPreview, updateMaterial } from '../controllers/materialController.js';
import { saveFeedback, listFeedback, feedbackSummary, facultyForFeedback } from '../controllers/feedbackController.js';
import {
  createCertificateRequest, listCertificateRequests, reviewCertificateRequest, printCertificate,
  withdrawCertificateRequest
} from '../controllers/certificateController.js';
import { departmentResults } from '../controllers/hodResultsController.js';
import {
  hodOverview, listAllocations as listHodAllocations, createAllocation, reviewAllocation, removeAllocation,
  facultyAllocations, hodTimetable, hodEffectiveTimetable, reviewTimetableSlot, publishTimetableSlot,
  attendanceRegisters, listAttendanceSessions, scheduleAttendance, cancelAttendanceSession, remindAttendance,
  listCorrections, reviewCorrection, requestCorrection, myCorrections, marksOverview,
  verifyMarksheet, publishInternalResults, listHodNotices, createHodNotice, hodRequests,
  facultyWorkload, allocationOptions, permissionSettings, updatePermissionSettings, exportHodReport
} from '../controllers/hodController.js';
import {
  listBooks, books, issueBook, returnBook, listIssues, libraryStats
} from '../controllers/libraryController.js';
import {
  enabledServices, myLibrary, returnMyBook, certificateOptions,
  myPlacements, applyToDrive, listDrives, saveDrive, listApplications, updateApplicationStatus,
  myProjects, submitProject, listProjects, saveProject, reviewSubmission
} from '../controllers/studentServicesController.js';
import {
  rooms, listRooms, allocateRoom, deallocateRoom, listAllocations,
  createComplaint, listComplaints, resolveComplaint, hostelStats
} from '../controllers/hostelController.js';
import {
  buses, listBuses, applyPass, listPasses, updatePass, transportStats
} from '../controllers/transportController.js';
import {
  requestReset, listResetRequests, resetPassword, rejectResetRequest
} from '../controllers/passwordResetController.js';
import {
  createRequest, listMyRequests, listAllRequests, reviewRequest, withdrawRequest
} from '../controllers/profileRequestController.js';
import {
  sessions, listSessionsWithMeta, createSessionRecord, updateSessionRecord,
  bulkStudents, bulkMarks, listMarks, promotionPreview, promoteStudents
} from '../controllers/academicController.js';
import {
  actionable, assignSection, createInvitation, decideInvitation, acceptInvitation,
  resolveImport, createActingAssignment, decideActingAssignment, acceptActingAssignment, auditTrail,
  myActingAssignments
} from '../controllers/adminOperationsController.js';
import {
  overview as setupOverview, getCollege, saveCollege, listSetup, createSetup,
  archiveSetup, removeSetup, snapshot as setupSnapshot
} from '../controllers/academicSetupController.js';
import {
  listUsers, createUser, importUsers, inviteUser, initiateRecovery, setStatus,
  transferUser, exitUser, assignRole, endRole, listRoles, delegation, grantDelegation, setCollegeScope
} from '../controllers/userAccountsController.js';
import {
  classList, rooms as academicRooms, approvedSubjects, createAllocation as adminCreateAllocation, draftTimetable,
  sharedOperations, allocationOverview
} from '../controllers/adminAcademicController.js';
import {
  syncSupport, queue, mine as mySupport, assign, forward, decide, createNotice as publishNotice
} from '../controllers/supportController.js';
import {
  collegeReport, exportReport, exportPermission, revokeExportPermission,
  auditHistory as collegeAudit
} from '../controllers/collegeReportsController.js';
import {
  feeAuthority, updateFeeSettings, feeComplaintQueue, routeFeeComplaint,
  examSessionApproval, examCellAccess, createDocumentComplaint, documentComplaints, documentComplaintOptions,
  decideDocumentComplaint, examAuthorityOverview
} from '../controllers/serviceAuthorityController.js';
import {
  previewImport, importEnrolments, verifyRollNumber, listEnrolments, setPlacement,
  transferEnrolment, promotionDecision, listPromotionDecisions, applyPromotion, recordHistory,
  profileCorrections, verifyProfileCorrection
} from '../controllers/enrolmentController.js';
import {
  effectiveAuthority, permissionCatalog, handoverHistory, authorityAuditHistory
} from '../controllers/academicAuthorityController.js';
import {
  createEscalation, listEscalations, getEscalation, decideEscalation, withdrawEscalation
} from '../controllers/escalationController.js';
import {
  timetableOversight, departmentOversightDetail
} from '../controllers/deanOversightController.js';
import {
  declineActingAssignment, cancelActingAssignment, requestActingExtension
} from '../controllers/adminOperationsController.js';

const router = Router();
const admin = requireRole('admin');
const faculty = requireRole('faculty');
const student = requireRole('student');
const hod = requireRole('hod');
const dean = requireRole('dean');
const examCell = requireRole('examCell');
const examOffice = requireRole('admin', 'examCell');
const leadership = requireRole('admin', 'hod', 'dean');

router.post('/auth/login', login);
// Public forgot-password request — an admin verifies and resets manually (no email/OTP).
router.post('/auth/reset-request', requestReset);
// Payment gateway server-to-server confirmation (signature checked inside).
router.post('/fees/razorpay/webhook', razorpayWebhook);

router.use(protect);
router.use(applyScope);
router.use(collegeScope);
// Step 04.5 — automatic authority expiry and pending handover without re-login.
router.use(async (req, res, next) => {
  try {
    await expireActingAssignments({ collegeId: req.collegeId, req });
  } catch (error) {
    console.error('Acting assignment expiry check failed:', error.message);
  }
  next();
});

// Profile & auth
router.get('/auth/me', me);
router.get('/auth/roles', myRoles);
router.post('/auth/active-role', setActiveRole);
router.post('/auth/change-password', changePassword);
router.get('/profile', getProfile);
router.put('/profile', updateProfile);
router.post('/profile/photo', discardUploadOnFailure, uploadPhoto);
router.put('/profile/preferences', student, updatePreferences);
// New mobile number / alternate email are saved only after a one-time code check.
router.post('/profile/verify/start', student, startVerification);
router.post('/profile/verify/confirm', student, confirmVerification);

// College & Academic Setup — profile, schools, departments, programmes,
// academic years/semesters (existing endpoints), batches, sections, lab groups,
// rooms/labs, subject catalogue versions and historical snapshots.
router.get('/admin/setup/overview', admin, setupOverview);
router.get('/admin/setup/college', admin, getCollege);
router.put('/admin/setup/college', admin, saveCollege);
router.get('/admin/setup/snapshot', admin, setupSnapshot);
router.get('/admin/setup/:type', admin, listSetup);
router.post('/admin/setup/:type', admin, createSetup);
router.put('/admin/setup/:type/:id/archive', admin, archiveSetup);
router.delete('/admin/setup/:type/:id', admin, removeSetup);

// Reports, exports and read-only audit history.
router.get('/admin/corrections', admin, listAdminCorrections);
router.put('/admin/corrections/:id/review', admin, adminReviewCorrection);
router.get('/admin/reports/college', admin, collegeReport);
router.get('/admin/reports/export', admin, exportReport);
router.get('/admin/reports/export-permission', admin, exportPermission);
router.post('/admin/reports/export-permission', admin, exportPermission);
router.delete('/admin/reports/export-permission/:identifier', admin, revokeExportPermission);
router.get('/audit', requireRole('admin', 'hod', 'dean', 'examCell', 'accounts'), collegeAudit);

// Notices & support requests: routing, forwarding and responsible-office decisions.
router.post('/admin/notices', admin, uploadDocuments.single('file'), publishNotice);
router.get('/support/queue', admin, queue);
router.post('/support/sync', admin, syncSupport);
router.get('/support/mine', protect, mySupport);
router.post('/support/:id/assign', admin, assign);
router.post('/support/:id/forward', admin, forward);
router.post('/support/:id/decide', protect, decide);

// Service authority: College Admin grants access, Accounts / Exam Cell decide.
router.get('/admin/authority/fees', admin, feeAuthority);
router.post('/admin/authority/fees', admin, feeAuthority);
router.get('/admin/authority/exam-overview', admin, examAuthorityOverview);
router.post('/admin/authority/exam-sessions', admin, examSessionApproval);
router.post('/admin/authority/exam-cell-access', admin, examCellAccess);

// Accounts service actions — College Admin alone is refused by the API.
router.get('/accounts/settings', requireDesignated('accounts'), (req, res, next) =>
  getSettings().then((settings) => res.json(settings)).catch(next));
router.put('/accounts/settings', requireDesignated('accounts'), updateFeeSettings);
router.get('/accounts/complaints', requireDesignated('accounts'), feeComplaintQueue);
router.put('/accounts/complaints/:id/route', requireDesignated('accounts'), routeFeeComplaint);
router.post('/accounts/payments', requireDesignated('accounts'), recordPayment);
router.put('/accounts/payments/:id/verify', requireDesignated('accounts'), verifyPayment);
router.post('/accounts/adjustments', requireDesignated('accounts'), createAdjustment);
router.put('/accounts/adjustments/:id/cancel', requireDesignated('accounts'), cancelAdjustment);

// Exam Cell service actions — same rule for admission, marks and results.
// Internal marks belong to the assigned faculty role (designated endpoint).
router.put('/faculty-authority/marks/:subjectId', requireDesignated('faculty'), saveMarkSheet);
router.post('/exam-authority/results/external-marks', requireDesignated('examCell'), enterExternalMarks);
router.post('/exam-authority/results/finalize/:semesterId', requireDesignated('examCell'), finalizeResults);
router.post('/exam-authority/results/publish/:semesterId', requireDesignated('examCell'), publishResults);
router.post('/exam-authority/admit/issue', requireDesignated('examCell'), issueAdmit);
router.post('/exam-authority/admit/reissue', requireDesignated('examCell'), reissueAdmit);
router.get('/student/document-complaints/options', student, documentComplaintOptions);
router.post('/student/document-complaints', student, createDocumentComplaint);
router.get('/document-complaints', protect, documentComplaints);
router.put('/document-complaints/:id/decide', requireDesignated('examCell'), decideDocumentComplaint);

// Admin academic operations: class lists, rooms, approved subjects/catalogue,
// draft timetable and approved allocation entry (decision + entry recorded).
router.get('/admin/academic/class-list', admin, classList);
router.get('/admin/academic/rooms', admin, academicRooms);
router.post('/admin/academic/rooms', admin, academicRooms);
router.get('/admin/academic/subjects', admin, approvedSubjects);
router.get('/admin/academic/allocations', admin, allocationOverview);
router.post('/admin/academic/allocations', admin, adminCreateAllocation);
router.post('/admin/academic/timetable/draft', admin, draftTimetable);
router.put('/admin/academic/timetable/draft/:id', admin, draftTimetable);
router.get('/admin/academic/shared-requests', admin, sharedOperations);

// Student enrolment & record management.
router.get('/admin/enrolments', admin, listEnrolments);
router.post('/admin/enrolments/preview', admin, previewImport);
router.post('/admin/enrolments/import', admin, importEnrolments);
router.get('/admin/enrolments/verify/:rollno', admin, verifyRollNumber);
router.put('/admin/enrolments/:rollno/placement', admin, setPlacement);
router.post('/admin/enrolments/:rollno/transfer', admin, transferEnrolment);
router.get('/admin/enrolments/history/:rollno', admin, recordHistory);
router.get('/admin/enrolments/profile-corrections', admin, profileCorrections);
router.post('/admin/enrolments/profile-corrections/:id/verify', admin, verifyProfileCorrection);
router.get('/admin/enrolments/promotion-decisions', admin, listPromotionDecisions);
router.post('/admin/enrolments/promotion-decision', admin, promotionDecision);
router.post('/admin/enrolments/promotion-apply', admin, applyPromotion);

// User accounts & role assignments: create/import, invitations, activation,
// password recovery, transfer vs exit, delegated and sensitive role grants.
router.get('/admin/users', admin, listUsers);
router.post('/admin/users', admin, createUser);
router.post('/admin/users/import', admin, importUsers);
router.post('/admin/users/invite', admin, inviteUser);
router.post('/admin/users/recovery', admin, initiateRecovery);
router.get('/admin/users/roles', admin, listRoles);
router.post('/admin/users/roles', admin, assignRole);
router.put('/admin/users/roles/:id/end', admin, endRole);
router.get('/admin/users/delegation', admin, delegation);
router.post('/admin/users/delegation', admin, grantDelegation);
router.put('/admin/users/:identifier/status', admin, setStatus);
router.put('/admin/users/:identifier/college', admin, setCollegeScope);
router.post('/admin/users/:identifier/transfer', admin, transferUser);
router.post('/admin/users/:identifier/exit', admin, exitUser);

// College Admin — actionable tasks, authorised assignments and audit trail.
router.get('/admin/actionable', admin, actionable);
router.put('/admin/enrolments/:rollno/section', admin, assignSection);
router.post('/admin/invitations', admin, createInvitation);
router.put('/admin/invitations/:id/decision', admin, decideInvitation);
router.post('/invitations/:id/accept', acceptInvitation);
router.put('/admin/imports/:id/resolve', admin, resolveImport);
router.post('/admin/acting-assignments', admin, createActingAssignment);
router.put('/admin/acting-assignments/:id/decision', admin, decideActingAssignment);
router.get('/acting-assignments/mine', requireRole('faculty', 'hod', 'dean', 'examCell'), myActingAssignments);
router.post('/acting-assignments/:id/accept', acceptActingAssignment);
router.post('/acting-assignments/:id/decline', declineActingAssignment);
router.post('/acting-assignments/:id/cancel', cancelActingAssignment);
router.post('/acting-assignments/:id/extension', requestActingExtension);
router.get('/admin/audit', admin, auditTrail);

// Step 04.5 — centralized effective authority, granular permissions,
// pending handover and authorized audit history.
router.get('/authority/effective', effectiveAuthority);
router.get('/authority/permissions', permissionCatalog);
// Audit and handover history are governance records: College Admin sees the
// college, HOD/Dean only their own department/school (narrowed in the handler).
router.get('/authority/handover', requireRole('admin', 'hod', 'dean'), handoverHistory);
router.get('/authority/audit', requireRole('admin', 'hod', 'dean'), authorityAuditHistory);

// Step 04.5 — academic escalation lifecycle.
router.get('/academic/escalations', listEscalations);
router.post('/academic/escalations', createEscalation);
router.get('/academic/escalations/:id', getEscalation);
router.post('/academic/escalations/:id/decision', decideEscalation);
router.post('/academic/escalations/:id/withdraw', withdrawEscalation);

// Profile change requests (approval workflow for sensitive fields)
router.post('/profile-requests', createRequest);
router.get('/profile-requests', listMyRequests);
router.get('/profile-requests/all', leadership, listAllRequests);
router.put('/profile-requests/:id/review', leadership, reviewRequest);
// The requester withdraws their own pending correction (owner checked in the handler).
router.post('/profile-requests/:id/withdraw', withdrawRequest);

// Faculty self-service (must precede /faculty/:id)
router.get('/faculty/allocations', faculty, facultyAllocations);
router.get('/faculty/assignment-scope', faculty, assignmentScope);
router.get('/faculty/corrections', faculty, myCorrections);
router.post('/faculty/corrections', faculty, facultyRequestCorrection);
router.put('/faculty/corrections/:id/verify', faculty, facultyVerifyCorrection);
router.post('/faculty/corrections/:id/withdraw', faculty, withdrawCorrection);
router.post('/student/corrections/:id/withdraw', student, withdrawCorrection);
router.post('/faculty/corrections/:id/resubmit', faculty, resubmitCorrection);
router.post('/student/corrections/:id/resubmit', student, resubmitCorrection);

// Dashboards
router.get('/dashboard/admin', admin, adminDashboard);
router.get('/dashboard/student', student, studentDashboard);
router.get('/dashboard/faculty', faculty, facultyDashboard);
router.get('/dashboard/hod', hod, requireHodPermission('view'), hodDashboard);
router.get('/dashboard/dean', dean, deanDashboard);

// Academic sessions, promotion and bulk import (admin only)
router.get('/academic-sessions', listSessionsWithMeta);
router.post('/academic-sessions', admin, createSessionRecord);
router.put('/academic-sessions/:id', admin, updateSessionRecord);
router.delete('/academic-sessions/:id', admin, sessions.remove);

router.get('/students/promotion-preview', admin, promotionPreview);
router.post('/students/promote', admin, promoteStudents);
router.post('/students/bulk', admin, bulkStudents);

router.get('/marks', listMarks);
router.post('/marks/bulk', admin, bulkMarks);

// Catalog
router.get('/courses', courses.list);
router.post('/courses', admin, courses.create);
router.put('/courses/:id', admin, courses.update);
router.delete('/courses/:id', admin, courses.remove);

router.get('/semesters', scopeSemesters, semesters.list);
router.post('/semesters', admin, scopeSemesters, semesters.create);
router.put('/semesters/:id', admin, scopeSemesters, semesters.update);
router.delete('/semesters/:id', admin, scopeSemesters, semesters.remove);

router.get('/subjects', listSubjects);
router.post('/subjects', admin, scopeSubjects, subjects.create);
router.put('/subjects/:id', admin, scopeSubjects, subjects.update);
router.delete('/subjects/:id', admin, scopeSubjects, subjects.remove);

router.get('/exams', listExams);
router.post('/exams', admin, exams.create);
router.put('/exams/:id', admin, exams.update);
router.delete('/exams/:id', admin, exams.remove);

// People
router.get('/students', requireRole('admin', 'hod', 'dean'), listStudents);
router.get('/students/:id', requireRole('admin', 'dean'), getStudent);
router.post('/students', admin, createStudent);
router.put('/students/:id', admin, updateStudent);
router.delete('/students/:id', admin, removeStudent);

router.get('/faculty', requireRole('admin', 'hod', 'dean'), listFaculty);
router.get('/faculty/:id', requireRole('admin', 'dean'), getFaculty);
router.post('/faculty', admin, createFaculty);
router.put('/faculty/:id', admin, updateFaculty);
router.delete('/faculty/:id', admin, removeFaculty);

// Management
router.get('/departments', requireRole('admin', 'dean'), listDepartments);
router.get('/hods', requireRole('admin', 'dean'), hods.list);
router.get('/admin/approval-rules', admin, approvalRules);
router.post('/admin/approval-rules', admin, approvalRules);
router.post('/admin/hod-change', admin, changeHod);
router.post('/hods', admin, createHod);
router.put('/hods/:id', admin, updateHod);
router.delete('/hods/:id', admin, hods.remove);
router.get('/deans', admin, deans.list);
router.post('/deans', admin, createDean);
router.put('/deans/:id', admin, updateDean);
router.delete('/deans/:id', admin, deans.remove);

router.get('/exam-cells', admin, examCells.list);
router.post('/exam-cells', admin, createExamCell);
router.put('/exam-cells/:id', admin, updateExamCell);
router.delete('/exam-cells/:id', admin, examCells.remove);

// Allotments & timetable
router.get('/allotments', listAllotments);
router.post('/allotments', admin, createAllotment);
router.delete('/allotments/:id', admin, removeAllotment);

router.get('/timetable', listTimetable);
// Authorized read-only conflict preview (same rules as every write path).
router.get('/timetable/conflicts/preview', requireRole('admin', 'hod'), previewConflicts);
router.get('/timetable/faculty', faculty, listFacultyTimetable);
router.get('/timetable/faculty/effective', faculty, facultyEffectiveTimetable);
router.post('/timetable', admin, createSlot);
router.delete('/timetable/:id', admin, removeSlot);

// Step 04.4 — occurrence-specific timetable change requests (cancellation,
// reschedule, substitution, room change, makeup) with HOD review and
// substitute acceptance. Backend controls every lifecycle transition.
router.get('/timetable-changes/preview', requireRole('faculty', 'hod', 'admin'), previewChange);
router.post('/timetable-changes/preview', requireRole('faculty', 'hod', 'admin'), previewChange);
router.get('/timetable-changes/substitutes', requireRole('faculty', 'hod', 'admin'), listSubstituteCandidates);
router.get('/timetable-changes', requireRole('faculty', 'hod', 'admin', 'dean'), listChangeRequests);
router.post('/timetable-changes', requireRole('faculty', 'hod', 'admin'), createChange);
router.get('/timetable-changes/:id', requireRole('faculty', 'hod', 'admin', 'dean'), getChangeRequest);
router.put('/timetable-changes/:id', requireRole('faculty', 'hod'), correctChange);
router.post('/timetable-changes/:id/submit', requireRole('faculty', 'hod'), submitChange);
router.post('/timetable-changes/:id/withdraw', requireRole('faculty', 'hod'), withdrawChange);
router.post('/timetable-changes/:id/substitute-response', faculty, respondSubstitute);

// Announcements
router.get('/announcements', listAnnouncements);
router.get('/announcements/all', leadership, listAllAnnouncements);
router.get('/announcements/:id', getAnnouncement);
router.post('/announcements', leadership, createAnnouncement);
router.post('/announcements/:id/attachments', leadership, uploadDocuments.single('file'), uploadNoticeAttachment);
router.put('/announcements/:id', leadership, updateAnnouncement);
router.delete('/announcements/:id', leadership, removeAnnouncement);

// Request clarification threads — owner (student) or reviewer can reply.
router.get('/requests/:kind/:reference/thread', getThread);
router.post('/requests/:kind/:reference/reply', replyToThread);

// Attendance
router.get('/attendance/students', faculty, studentsForSubject);
router.get('/attendance/all', requireRole('admin', 'hod'), listAllAttendance);
router.get('/attendance/occurrences', requireRole('faculty', 'hod', 'dean', 'admin'), attendanceOccurrences);
router.get('/attendance/sessions', requireRole('faculty', 'hod', 'dean', 'admin'), listOccurrenceSessions);
router.post('/attendance/sessions/open', requireRole('faculty', 'hod'), openSession);
router.post('/attendance/sessions/:id/delivery', requireRole('faculty', 'hod'), confirmDelivery);
router.get('/attendance/sessions/:id', requireRole('faculty', 'hod', 'dean', 'admin'), getAttendanceSession);
router.get('/attendance/sessions/:id/history', requireRole('faculty', 'hod', 'dean', 'admin'), sessionHistory);
router.post('/attendance/sessions/:id/submit', requireRole('faculty', 'hod', 'admin'), submitSession);
router.post('/attendance/sessions/:id/finalize', requireRole('faculty', 'hod', 'admin'), finalizeSession);
router.post('/attendance/sessions/:id/lock', requireRole('hod', 'admin'), lockSession);
router.post('/attendance/sessions/:id/reopen', requireRole('hod', 'admin'), reopenSession);
router.post('/attendance/sessions/:id/cancel', requireRole('faculty', 'hod', 'admin'), cancelSession);
router.get('/attendance', listAttendance);
router.post('/attendance', faculty, submitAttendance);
// Admin/HOD correction of attendance recorded by faculty
router.put('/attendance/:id', requireRole('admin', 'hod'), updateAttendanceRecord);
router.delete('/attendance/:id', requireRole('admin', 'hod'), deleteAttendanceRecord);

// Assignments
router.post('/assignments/preview', faculty, previewAssignment);
router.get('/assignments/master', listMasterAssignments);
router.get('/assignments/master/:id/submissions', requireRole('faculty', 'admin'), masterSubmissions);
router.put('/assignments/master/:id/publish', requireRole('faculty', 'admin'), publishAssignmentMarks);
router.get('/assignments', listAssignments);
router.post('/assignments', faculty, createAssignment);
router.put('/assignments/:id', updateAssignment);
router.post('/assignments/:id/submit', student, submitAssignmentFile);
router.post('/assignments/:id/attachment', student, uploadDraftAttachment);
router.delete('/assignments/:id/attachment', student, removeDraftAttachment);
router.get('/assignments/:id/receipt', student, assignmentReceipt);
router.put('/assignments/:id/grade', requireRole('faculty', 'admin'), gradeSubmission);
router.delete('/assignments/:id', requireRole('faculty', 'admin'), removeAssignment);

// Notifications & events
router.get('/notifications', listNotifications);
router.post('/notifications', leadership, createNotification);
router.put('/notifications/:id/read', markRead);
router.delete('/notifications/:id', leadership, removeNotification);

router.get('/events', listEvents);
router.post('/events', leadership, createEvent);
router.put('/events/:id', leadership, updateEvent);
router.delete('/events/:id', leadership, removeEvent);

// Leave workflow
router.post('/leave-requests', requireRole('student', 'faculty', 'hod'), createLeave);
router.get('/leave-requests', listLeaves);
router.put('/leave-requests/:id/review', leadership, reviewLeave);
router.post('/leave-requests/:id/withdraw', requireRole('student', 'faculty', 'hod'), withdrawLeave);

// Reports
router.get('/reports/attendance', requireRole('admin', 'hod', 'dean'), attendanceReport);
router.get('/reports/shortage', requireRole('admin', 'hod', 'dean'), shortageReport);

// Step 04.7 - role-scoped academic reporting, exports and audit views.
const step047Reporter = requireRole('student', 'faculty', 'hod', 'dean', 'admin');
router.get('/step047/reports', step047Reporter, requireReportAccess('view'), listStep047Reports);
router.get('/step047/audit', requireRole('faculty', 'hod', 'dean', 'admin'), requireReportAccess('view'), step047AuditView);
router.get('/step047/reports/:type/export', step047Reporter, requireReportAccess('export'), exportStep047Report);
router.get('/step047/reports/:type', step047Reporter, requireReportAccess('view'), getStep047Report);

// Student portal
router.get('/student/subjects', student, mySubjects);
router.get('/student/attendance', student, myAttendance);
router.post('/student/attendance/:id/correction', student, studentRequestCorrection);
router.get('/student/timetable', student, myTimetable);
router.get('/student/timetable-changes', student, listStudentChanges);
router.get('/student/requests', student, myRequests);
router.get('/student/electives', student, myElectives);
router.post('/student/electives', student, chooseElective);
router.delete('/student/electives/:id', student, withdrawElective);

// Exam registration, published schedule and admit card (all inside the student login).
router.get('/student/exam-options', student, examOptions);
router.get('/student/exams', student, examOverview);
router.post('/student/exams/register', student, submitRegistration);
router.post('/student/exams/admit-correction', student, discardUploadOnFailure, uploadDocuments.single('document'), raiseAdmitCorrection);
router.get('/student/exams/corrections', student, listAdmitCorrections);

// Fees
router.get('/fees/structures', requireRole('admin', 'hod'), listStructures);
router.post('/fees/structures', admin, saveStructure);
router.put('/fees/structures/:id', admin, saveStructure);
router.delete('/fees/structures/:id', admin, removeStructure);
router.get('/fees/status', requireRole('admin', 'hod'), feeStatusList);
router.get('/fees/student/:rollno', admin, studentFeeAccount);
router.post('/fees/payments', admin, recordPayment);
router.delete('/fees/payments/:id', admin, removePayment);
router.post('/fees/remind', admin, sendReminders);
router.get('/fees/me', student, myFees);
router.get('/fees/receipt/:id', requireRole('admin', 'student'), receipt);
router.post('/fees/online/order', student, createOnlineOrder);
router.post('/fees/online/verify', student, verifyOnlinePayment);
router.post('/fees/payments/:id/refresh', requireRole('admin', 'student'), refreshPayment);
router.post('/fees/offline-claims', student, reportOfflinePayment);
router.get('/fees/verification', admin, verificationQueue);
router.put('/fees/payments/:id/verify', admin, verifyPayment);
router.post('/fees/adjustments', admin, createAdjustment);
router.put('/fees/adjustments/:id/cancel', admin, cancelAdjustment);
router.post('/fees/complaints', student, createFeeComplaint);
router.get('/fees/complaints', requireRole('admin', 'student'), listFeeComplaints);
router.put('/fees/complaints/:id', admin, respondFeeComplaint);

// Results & marks
router.get('/results/me', student, myResults);
router.get('/results/me/:semesterId/pdf', student, resultMarksheetPdf);
router.get('/results/overview', admin, resultOverview);
router.get('/results/scheme/:semesterId', requireRole('admin', 'faculty', 'examCell'), getScheme);
router.put('/results/scheme/:semesterId', admin, saveScheme);
router.post('/results/publish/:semesterId', preferRole('examCell'), requireRole('admin', 'examCell'), publishResults);
router.get('/marks/subjects', faculty, facultyMarkSubjects);
router.get('/marks/:subjectId', requireRole('admin', 'faculty'), getMarkSheet);
router.put('/marks/:subjectId', requireRole('admin', 'faculty'), saveMarkSheet);
router.post('/marks/:subjectId/unlock', admin, unlockMarkSheet);

// Notes / study material
router.get('/materials', listMaterials);
router.post('/faculty/material-preview', requireRole('faculty', 'admin', 'hod'), materialPreview);
router.post('/materials', requireRole('faculty', 'admin', 'hod'), createMaterial);
router.delete('/materials/:id', requireRole('faculty', 'admin', 'hod'), removeMaterial);
router.put('/materials/:id/publish', requireRole('faculty', 'admin', 'hod'), publishMaterial);
router.put('/materials/:id', requireRole('faculty', 'admin', 'hod'), updateMaterial);

// Student feedback about faculty
router.post('/feedback', student, saveFeedback);
router.get('/feedback/faculty-list', requireRole('student', 'faculty', 'hod', 'admin', 'dean'), facultyForFeedback);
router.get('/feedback', listFeedback);
router.get('/feedback/summary', requireRole('faculty', 'hod', 'admin', 'dean'), feedbackSummary);

// Certificate requests (bonafide, TC, migration, character)
router.post('/certificates', student, createCertificateRequest);
router.get('/certificates', requireRole('student', 'hod', 'admin', 'dean'), listCertificateRequests);
router.get('/certificates/:id/print', requireRole('student', 'hod', 'admin', 'dean'), printCertificate);
router.put('/certificates/:id/review', leadership, reviewCertificateRequest);
router.post('/certificates/:id/withdraw', student, withdrawCertificateRequest);

// HOD department result dashboard
router.get('/results/department', requireRole('hod', 'admin', 'dean'), departmentResults);

// HOD governance — three questions, allocations, timetable, attendance, marks, notices, requests
const hodView = [hod, requireHodPermission('view')];
const hodAssign = [hod, requireHodPermission('view', 'assign')];
const hodApprove = [hod, requireHodPermission('view', 'approve')];
const hodPublish = [hod, requireHodPermission('view', 'publish')];
const hodLegacyPublish = [...hodPublish, (req, res, next) => {
  if (req.authority.isActing) {
    return res.status(403).json({ message: 'This action requires permanent HOD authority' });
  }
  next();
}];
const hodExport = [hod, requireHodPermission('view', 'export')];

router.get('/hod/overview', ...hodView, hodOverview);
router.get('/hod/permissions', ...hodView, permissionSettings);
router.put('/hod/permissions', admin, updatePermissionSettings);
router.get('/hod/workload', ...hodView, facultyWorkload);
router.get('/hod/allocation-options', ...hodView, allocationOptions);
router.get('/hod/allocations', ...hodView, listHodAllocations);
router.post('/hod/allocations', ...hodAssign, createAllocation);
router.put('/hod/allocations/:id/review', ...hodApprove, reviewAllocation);
router.delete('/hod/allocations/:id', ...hodAssign, removeAllocation);
router.get('/hod/timetable', ...hodView, hodTimetable);
router.get('/hod/timetable/effective', ...hodView, hodEffectiveTimetable);
router.put('/hod/timetable/:id/review', ...hodApprove, reviewTimetableSlot);
router.post('/hod/timetable/:id/publish', ...hodPublish, publishTimetableSlot);
router.get('/hod/timetable-changes', ...hodView, listTimetableChanges);
router.get('/hod/timetable-change-requests', ...hodView, listChangeRequests);
router.post('/hod/timetable-changes/:id/review', ...hodApprove, reviewChange);
router.post('/hod/timetable-changes/:id/assign-substitute', ...hodApprove, assignChangeSubstitute);
router.post('/hod/timetable-changes/:id/reverse', ...hodApprove, reverseChange);
router.post('/hod/timetable/:id/changes', ...hodLegacyPublish, saveTimetableChange);
router.delete('/hod/timetable-changes/:id', ...hodLegacyPublish, removeTimetableChange);
router.get('/hod/electives', ...hodView, listElectiveRegistrations);
router.put('/hod/electives/window', ...hodApprove, saveElectiveWindow);
router.put('/hod/electives/:id/review', ...hodApprove, reviewElectiveRegistration);
router.get('/admin/timetable-changes', admin, listTimetableChanges);
router.get('/admin/timetable-change-requests', admin, listChangeRequests);
router.post('/admin/timetable/:id/changes', admin, saveTimetableChange);
router.delete('/admin/timetable-changes/:id', admin, removeTimetableChange);
router.get('/admin/electives', admin, listElectiveRegistrations);
router.put('/admin/electives/window', admin, saveElectiveWindow);
router.put('/admin/electives/:id/review', admin, reviewElectiveRegistration);
router.get('/hod/attendance', ...hodView, attendanceRegisters);
router.get('/hod/attendance/sessions', ...hodView, listAttendanceSessions);
router.post('/hod/attendance/sessions', ...hodAssign, scheduleAttendance);
router.put('/hod/attendance/sessions/:id/cancel', ...hodApprove, cancelAttendanceSession);
router.post('/hod/attendance/remind', ...hodView, remindAttendance);
router.get('/hod/corrections', ...hodView, listCorrections);
router.put('/hod/corrections/:id/review', ...hodApprove, hodReviewCorrection);
router.get('/hod/marks', ...hodView, marksOverview);
router.post('/hod/marks/verify', ...hodApprove, verifyMarksheet);
router.post('/hod/results/publish', ...hodLegacyPublish, publishInternalResults);
router.get('/hod/notices', ...hodView, listHodNotices);
router.post('/hod/notices', ...hodAssign, createHodNotice);
router.get('/hod/requests', ...hodView, hodRequests);
router.get('/hod/reports/export', ...hodExport, exportHodReport);

// Admit card — PDF is the latest issued card only; student role is scoped to self.
router.get('/admit/pdf', requireRole('student', 'examCell', 'admin'), admitCardPdf);
router.get('/admit/me', student, myAdmitCard);
router.get('/admit/settings', admin, getAdmitSettings);
router.put('/admit/settings', admin, saveAdmitSettings);
router.get('/admit/eligibility', admin, eligibilityList);
router.post('/admit/override', admin, addOverride);
router.delete('/admit/override/:rollno', admin, removeOverride);

// Exam Cell office — sessions, date sheet, registration review and card issue.
router.get('/exam-cell/sessions', examOffice, listExamSessions);
router.post('/exam-cell/sessions', examOffice, saveExamSession);
router.put('/exam-cell/sessions/:id', examOffice, saveExamSession);
router.delete('/exam-cell/sessions/:id', examOffice, removeExamSession);
router.get('/exam-cell/schedule', examOffice, listSchedule);
router.post('/exam-cell/schedule', examOffice, savePaper);
router.put('/exam-cell/schedule/:id', examOffice, savePaper);
router.delete('/exam-cell/schedule/:id', examOffice, removePaper);
router.get('/exam-cell/registrations', examOffice, registrationList);
router.put('/exam-cell/registrations/:id/review', examOffice, reviewRegistration);
router.get('/exam-cell/admit-queue', examOffice, admitQueue);
router.post('/exam-cell/admit/issue', examOffice, issueAdmit);
router.post('/exam-cell/admit/reissue', examOffice, reissueAdmit);
router.post('/exam-cell/admit/hold', examOffice, holdAdmit);
router.get('/exam-cell/corrections', examOffice, examCorrectionList);
router.put('/exam-cell/corrections/:id/review', examOffice, examReviewCorrection);

// Password reset requests (admin-only reset)
router.get('/auth/reset-requests', admin, listResetRequests);
router.put('/auth/reset-requests/:id/reset', admin, resetPassword);
router.put('/auth/reset-requests/:id/reject', admin, rejectResetRequest);

// Library
router.get('/library/books', listBooks);
router.post('/library/books', requireRole('admin', 'hod'), books.create);
router.put('/library/books/:id', requireRole('admin', 'hod'), books.update);
router.delete('/library/books/:id', requireRole('admin', 'hod'), books.remove);
router.get('/library/stats', requireRole('admin', 'hod', 'dean'), libraryStats);
router.get('/library/issues', listIssues);
router.post('/library/issue', requireRole('admin', 'hod'), issueBook);
router.post('/library/return/:id', requireRole('admin', 'hod'), returnBook);

// Student services — enabled services + student views/actions
router.get('/services', enabledServices);
router.get('/student/library', student, myLibrary);
router.post('/student/library/return/:id', student, returnMyBook);
router.get('/student/certificates/options', student, certificateOptions);
router.get('/student/placements', student, myPlacements);
router.post('/student/placements/:driveId/apply', student, applyToDrive);
router.get('/student/projects', student, myProjects);
router.post('/student/projects/:projectId/submissions', student, discardUploadOnFailure, uploadDocuments.single('file'), submitProject);

// Placement cell (admin) — drives and applications
router.get('/admin/placements', admin, listDrives);
router.post('/admin/placements', admin, saveDrive);
router.put('/admin/placements/:id', admin, saveDrive);
router.get('/admin/placements/applications', admin, listApplications);
router.put('/admin/placements/applications/:id/status', admin, updateApplicationStatus);

// Projects (admin/faculty) — assignment and guide feedback
router.get('/admin/projects', requireRole('admin', 'faculty', 'hod'), listProjects);
router.post('/admin/projects', requireRole('admin', 'hod'), saveProject);
router.put('/admin/projects/:id', requireRole('admin', 'hod'), saveProject);
router.put('/admin/projects/submissions/:id/review', requireRole('admin', 'faculty', 'hod'), reviewSubmission);

// Hostel
router.get('/hostel/rooms', listRooms);
router.post('/hostel/rooms', requireRole('admin', 'hod'), rooms.create);
router.put('/hostel/rooms/:id', requireRole('admin', 'hod'), rooms.update);
router.delete('/hostel/rooms/:id', requireRole('admin', 'hod'), rooms.remove);
router.get('/hostel/stats', requireRole('admin', 'hod', 'dean'), hostelStats);
router.get('/hostel/allocations', listAllocations);
router.post('/hostel/allocate', requireRole('admin', 'hod'), allocateRoom);
router.post('/hostel/deallocate/:id', requireRole('admin', 'hod'), deallocateRoom);
router.get('/hostel/complaints', listComplaints);
router.post('/hostel/complaints', student, createComplaint);
router.put('/hostel/complaints/:id', leadership, resolveComplaint);

// Transport
router.get('/transport/buses', listBuses);
router.post('/transport/buses', requireRole('admin', 'hod'), buses.create);
router.put('/transport/buses/:id', requireRole('admin', 'hod'), buses.update);
router.delete('/transport/buses/:id', requireRole('admin', 'hod'), buses.remove);
router.get('/transport/stats', requireRole('admin', 'hod', 'dean'), transportStats);
router.get('/transport/passes', listPasses);
router.post('/transport/passes', requireRole('student', 'faculty'), applyPass);
router.put('/transport/passes/:id', requireRole('admin', 'hod'), updatePass);

// Dean of School — school-scoped governance
const deanView = [dean, requireDeanPermission('view')];
const deanViewReview = [dean, requireDeanPermission('view', 'review')];
const deanApprove = [dean, requireDeanPermission('view', 'review', 'approve')];
const deanPublish = [dean, requireDeanPermission('view', 'review', 'publish')];
const deanExport = [dean, requireDeanPermission('view', 'export')];

// Step 04.5 — read-only Dean / Acting Dean timetable oversight.
router.get('/dean/timetable-oversight', timetableOversight);
router.get('/dean/timetable-oversight/departments/:departmentId', departmentOversightDetail);

router.get('/dean/dashboard', ...deanView, deanSchoolDashboard);
router.get('/dean/departments', ...deanView, deanDepartments);
router.get('/dean/departments/:departmentId', ...deanView, deanDepartmentDetail);
router.get('/dean/academics', ...deanView, deanAcademics);
router.get('/dean/permissions', ...deanView, deanPermissions);
router.put('/dean/permissions', admin, updateDeanPermissions);
router.get('/dean/audit', ...deanView, auditHistory);
router.get('/dean/reports/export', ...deanExport, exportDeanReport);

router.get('/dean/shared-requests', requireRole('dean', 'hod'), listSharedRequests);
router.get('/dean/shared-requests/mine', hod, mySharedRequests);
router.get('/dean/shared-requests/options', hod, sharedRequestOptions);
router.get('/dean/shared-requests/:id/context', requireRole('dean', 'hod'), sharedRequestContext);
router.get('/dean/shared-requests/:id', requireRole('dean', 'hod'), getSharedRequest);
router.post('/dean/shared-requests', [hod, requireHodPermission('view', 'assign')], createSharedRequest);
router.put('/dean/shared-requests/:id/resubmit', hod, resubmitSharedRequest);
router.put('/dean/shared-requests/:id/recommend', hod, recommendSharedRequest);
router.put('/dean/shared-requests/:id/decision', ...deanApprove, decideSharedRequest);

router.get('/dean/requests', ...deanViewReview, listResourceRequests);
router.post('/dean/requests', hod, createResourceRequest);
router.get('/dean/requests/mine', hod, myResourceRequests);
router.put('/dean/requests/:id/decision', ...deanApprove, decideResourceRequest);

router.get('/dean/bookings', ...deanView, listBookings);
router.post('/dean/bookings', hod, createBooking);
router.put('/dean/bookings/:id/decision', ...deanApprove, decideBooking);

router.get('/dean/results', ...deanViewReview, listResultApprovals);
router.put('/dean/results/:id/decision', ...deanPublish, decideResultApproval);

// Exam Cell — external marks entry and final result publication
router.post('/exam-cell/results/external-marks', examOffice, enterExternalMarks);
router.get('/exam-cell/results/revaluation-requests', examOffice, listRevaluationRequests);
// Acting role matters here: an employee holding both College Admin and Exam Cell
// must publish through the Exam Cell authority, and the audit records that role.
router.post('/exam-cell/results/finalize/:semesterId', preferRole('examCell'), examOffice, finalizeResults);

// Student — revaluation requests
router.post('/student/results/revaluation-request', student, applyRevaluation);
router.get('/student/results/revaluation-requests', student, listRevaluationRequests);
router.put('/student/results/revaluation-requests/:id/review', examCell, reviewRevaluation);

router.get('/dean/notices', ...deanView, listNotices);
router.post('/dean/notices', hod, createNotice);

export default router;
