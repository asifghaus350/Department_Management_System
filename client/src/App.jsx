import { Navigate, Route, Routes } from 'react-router-dom';
import { homeFor } from './utils/roleHome';
import { useAuth } from './context/AuthContext';
import ProtectedRoute from './components/ProtectedRoute';
import Layout from './components/Layout';
import Login from './pages/Login';
import ForgotPassword from './pages/ForgotPassword';
import ChangePassword from './pages/ChangePassword';

import AdminDashboard from './pages/admin/Dashboard';
import ActionableTasks from './pages/admin/ActionableTasks';
import AdminAudit from './pages/admin/AdminAudit';
import CollegeSetup from './pages/admin/CollegeSetup';
import UserAccounts from './pages/admin/UserAccounts';
import StudentEnrolment from './pages/admin/StudentEnrolment';
import AdminAcademicOps from './pages/admin/AdminAcademicOps';
import FeesExamsAuthority from './pages/admin/FeesExamsAuthority';
import NoticesSupport from './pages/admin/NoticesSupport';
import ReportsAudit from './pages/admin/ReportsAudit';
import Students from './pages/admin/Students';
import Faculty from './pages/admin/Faculty';
import Courses from './pages/admin/Courses';
import AdminTimetable from './pages/admin/Timetable';
import Announcements from './pages/admin/Announcements';
import Management from './pages/admin/Management';
import ProfileRequests from './pages/admin/ProfileRequests';
import AdminFees from './pages/admin/Fees';
import AdminResults from './pages/admin/Results';
import AdminExams from './pages/admin/Exams';
import Academic from './pages/admin/Academic';
import AttendanceAdmin from './pages/admin/AttendanceAdmin';
import Certificates from './pages/Certificates';
import FacultyMaterials from './pages/faculty/Materials';
import FacultyFeedback from './pages/faculty/Feedback';
import StudentMaterials from './pages/student/Materials';
import StudentFeedback from './pages/student/Feedback';
import HodResults from './pages/hod/Results';
import HodOverview from './pages/hod/Overview';
import HodAllocations from './pages/hod/Allocations';
import HodTimetable from './pages/hod/Timetable';
import Electives from './pages/hod/Electives';
import HodAttendance from './pages/hod/Attendance';
import HodMarks from './pages/hod/Marks';
import HodNotices from './pages/hod/Notices';
import HodReports from './pages/hod/Reports';
import HodSharedRequests from './pages/hod/SharedRequests';
import HodResourceRequests from './pages/hod/ResourceRequests';
import DeanAcademics from './pages/dean/Academics';
import DeanSharedRequests from './pages/dean/SharedRequests';
import DeanRequests from './pages/dean/Requests';
import DeanBookings from './pages/dean/Bookings';
import DeanResults from './pages/dean/Results';
import DeanNotices from './pages/dean/Notices';
import DeanReports from './pages/dean/Reports';
import FacultySubjects from './pages/faculty/Subjects';
import AdminLibrary from './pages/admin/Library';
import AdminHostel from './pages/admin/Hostel';
import AdminTransport from './pages/admin/Transport';
import PasswordRequests from './pages/admin/PasswordRequests';
import StudentLibrary from './pages/student/Library';
import StudentHostel from './pages/student/Hostel';
import Transport from './pages/Transport';

import StudentDashboard from './pages/student/Dashboard';
import StudentTimetable from './pages/student/Timetable';
import Assignments from './pages/student/Assignments';
import Exams from './pages/student/Exams';
import StudentSubjects from './pages/student/Subjects';
import StudentAttendance from './pages/student/Attendance';
import StudentFees from './pages/student/Fees';
import StudentResults from './pages/student/Results';
import StudentProfile from './pages/student/Profile';
import StudentRequests from './pages/student/Requests';
import StudentNotices from './pages/student/Notices';
import StudentPlacements from './pages/student/Placements';
import StudentProjects from './pages/student/Projects';
import StudentSupportRequests from './pages/student/SupportRequests';
import StudentDocumentHelp from './pages/student/DocumentHelp';
import AdminPlacements from './pages/admin/Placements';
import AdminProjects from './pages/admin/Projects';
import AdminServices from './pages/admin/Services';
import ExamCellExams from './pages/examCell/Exams';
import ExamCellResults from './pages/examCell/Results';

import FacultyDashboard from './pages/faculty/Dashboard';
import FacultyAttendance from './pages/faculty/Attendance';
import FacultyWorkload from './pages/faculty/Workload';
import FacultyAssignments from './pages/faculty/Assignments';
import FacultyTimetable from './pages/faculty/Timetable';
import FacultyMarks from './pages/faculty/Marks';

import HodDashboard from './pages/hod/Dashboard';
import HodPeople from './pages/hod/People';
import DeanDashboard from './pages/dean/Dashboard';
import DeanTimetableOversight from './pages/dean/TimetableOversight.jsx';
import DeanDepartments from './pages/dean/Departments';

import Events from './pages/Events';
import LeaveRequests from './pages/LeaveRequests';
import Reports from './pages/Reports';
import AcademicReports from './pages/AcademicReports';
import Profile from './pages/Profile';
import Notifications from './pages/Notifications';

const commonRoutes = [
  <Route key="profile" path="profile" element={<Profile />} />,
  <Route key="notifications" path="notifications" element={<Notifications />} />
];

function Home() {
  const { user } = useAuth();
  return <Navigate to={user ? homeFor(user.role) : '/login'} replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/login" element={<Login />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/change-password" element={<ProtectedRoute><ChangePassword /></ProtectedRoute>} />

      <Route path="/admin" element={<ProtectedRoute roles={['admin']}><Layout role="admin" /></ProtectedRoute>}>
        <Route index element={<AdminDashboard />} />
        <Route path="college-setup" element={<CollegeSetup />} />
        <Route path="user-accounts" element={<UserAccounts />} />
        <Route path="enrolment" element={<StudentEnrolment />} />
        <Route path="academic-operations" element={<AdminAcademicOps />} />
        <Route path="service-authority" element={<FeesExamsAuthority />} />
        <Route path="notices-support" element={<NoticesSupport />} />
        <Route path="reports-audit" element={<ReportsAudit />} />
        <Route path="actionable" element={<ActionableTasks />} />
        <Route path="invitations" element={<ActionableTasks initialKind="staffInvitations" />} />
        <Route path="acting-assignments" element={<ActionableTasks initialKind="actingExpiring" />} />
        <Route path="audit" element={<AdminAudit />} />
        <Route path="students" element={<Students />} />
        <Route path="faculty" element={<Faculty />} />
        <Route path="courses" element={<Courses />} />
        <Route path="timetable" element={<AdminTimetable />} />
        <Route path="announcements" element={<Announcements />} />
        <Route path="management" element={<Management />} />
        <Route path="academic" element={<Academic />} />
        <Route path="attendance-control" element={<AttendanceAdmin />} />
        <Route path="electives" element={<Electives base="/api/admin" />} />
        <Route path="profile-requests" element={<ProfileRequests />} />
        <Route path="fees" element={<AdminFees />} />
        <Route path="exams" element={<AdminExams />} />
        <Route path="results" element={<AdminResults />} />
        <Route path="reports" element={<Reports />} />
        <Route path="academic-reports" element={<AcademicReports />} />
        <Route path="events" element={<Events />} />
        <Route path="certificates" element={<Certificates />} />
        <Route path="library" element={<AdminLibrary />} />
        <Route path="hostel" element={<AdminHostel />} />
        <Route path="transport" element={<AdminTransport />} />
        <Route path="password-requests" element={<PasswordRequests />} />
        <Route path="placements" element={<AdminPlacements />} />
        <Route path="projects" element={<AdminProjects />} />
        <Route path="services" element={<AdminServices />} />
        {commonRoutes}
      </Route>

      <Route path="/student" element={<ProtectedRoute roles={['student']}><Layout role="student" /></ProtectedRoute>}>
        <Route index element={<StudentDashboard />} />
        <Route path="timetable" element={<StudentTimetable />} />
        <Route path="assignments" element={<Assignments />} />
        <Route path="subjects" element={<StudentSubjects />} />
        <Route path="attendance" element={<StudentAttendance />} />
        <Route path="reports" element={<AcademicReports />} />
        <Route path="fees" element={<StudentFees />} />
        <Route path="results" element={<StudentResults />} />
        <Route path="exams" element={<Exams />} />
        <Route path="leave" element={<LeaveRequests />} />
        <Route path="events" element={<Events />} />
        <Route path="materials" element={<StudentMaterials />} />
        <Route path="feedback" element={<StudentFeedback />} />
        <Route path="certificates" element={<Certificates />} />
        <Route path="library" element={<StudentLibrary />} />
        <Route path="hostel" element={<StudentHostel />} />
        <Route path="transport" element={<Transport />} />
        <Route path="profile" element={<StudentProfile />} />
        <Route path="requests" element={<StudentRequests />} />
        <Route path="service-authority" element={<StudentDocumentHelp />} />
        <Route path="notices-support" element={<StudentSupportRequests />} />
        <Route path="notices" element={<StudentNotices />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="placements" element={<StudentPlacements />} />
        <Route path="projects" element={<StudentProjects />} />
      </Route>

      <Route path="/faculty" element={<ProtectedRoute roles={['faculty']}><Layout role="faculty" /></ProtectedRoute>}>
        <Route index element={<FacultyDashboard />} />
        <Route path="attendance" element={<FacultyAttendance />} />
        <Route path="workload" element={<FacultyWorkload />} />
        <Route path="reports" element={<AcademicReports />} />
        <Route path="assignments" element={<FacultyAssignments />} />
        <Route path="marks" element={<FacultyMarks />} />
        <Route path="timetable" element={<FacultyTimetable />} />
        <Route path="leave" element={<LeaveRequests />} />
        <Route path="events" element={<Events />} />
        <Route path="materials" element={<FacultyMaterials />} />
        <Route path="feedback" element={<FacultyFeedback />} />
        <Route path="transport" element={<Transport />} />
        <Route path="subjects" element={<FacultySubjects />} />
        {commonRoutes}
      </Route>

      <Route path="/hod" element={<ProtectedRoute roles={['hod']}><Layout role="hod" /></ProtectedRoute>}>
        <Route index element={<HodDashboard />} />
        <Route path="overview" element={<HodOverview />} />
        <Route path="allocations" element={<HodAllocations />} />
        <Route path="timetable" element={<HodTimetable />} />
        <Route path="electives" element={<Electives base="/api/hod" />} />
        <Route path="attendance" element={<HodAttendance />} />
        <Route path="marks" element={<HodMarks />} />
        <Route path="notices" element={<HodNotices />} />
        <Route path="shared-requests" element={<HodSharedRequests />} />
        <Route path="resource-requests" element={<HodResourceRequests />} />
        <Route path="results" element={<HodResults />} />
        <Route path="certificates" element={<Certificates />} />
        <Route path="people" element={<HodPeople />} />
        <Route path="leave" element={<LeaveRequests />} />
        <Route path="profile-requests" element={<ProfileRequests />} />
        <Route path="reports" element={<HodReports />} />
        <Route path="academic-reports" element={<AcademicReports />} />
        <Route path="announcements" element={<Announcements />} />
        <Route path="events" element={<Events />} />
        {commonRoutes}
      </Route>

      <Route path="/exam-cell" element={<ProtectedRoute roles={['examCell']}><Layout role="examCell" /></ProtectedRoute>}>
        <Route index element={<ExamCellExams />} />
        <Route path="results" element={<ExamCellResults />} />
        <Route path="service-authority" element={<FeesExamsAuthority />} />
        {/* Profile and the bell's "View all notifications" link land here too. */}
        {commonRoutes}
      </Route>

      <Route path="/dean" element={<ProtectedRoute roles={['dean']}><Layout role="dean" /></ProtectedRoute>}>
        <Route index element={<DeanDashboard />} />
        <Route path="timetable-oversight" element={<DeanTimetableOversight />} />
        <Route path="departments" element={<DeanDepartments />} />
        <Route path="academics" element={<DeanAcademics />} />
        <Route path="shared-requests" element={<DeanSharedRequests />} />
        <Route path="requests" element={<DeanRequests />} />
        <Route path="bookings" element={<DeanBookings />} />
        <Route path="results" element={<DeanResults />} />
        <Route path="notices" element={<DeanNotices />} />
        <Route path="reports" element={<DeanReports />} />
        <Route path="academic-reports" element={<AcademicReports />} />
        <Route path="leave" element={<LeaveRequests />} />
        <Route path="profile-requests" element={<ProfileRequests />} />
        <Route path="announcements" element={<Announcements />} />
        <Route path="events" element={<Events />} />
        {commonRoutes}
      </Route>

      <Route path="*" element={<Home />} />
    </Routes>
  );
}
