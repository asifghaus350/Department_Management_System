@echo off
cd /d "C:\Users\asifg\Desktop\Department_Management_System\server"
findstr /i "timetable\|Timetable" .\src\controllers\adminAcademicController.js >nul
echo Errorlevel: %errorlevel%