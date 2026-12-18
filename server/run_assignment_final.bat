@echo off
cd /d "C:\Users\asifg\Desktop\Department_Management_System\server"
node --test "tests\integration\assignmentScope.int.mjs" > assignment_final.txt 2>&1
findstr /c:"✖" assignment_final.txt > failures.txt 2>nul || echo no failures found
echo.
echo === Assignment Scope Failures ===
type failures.txt
echo.
echo === Test summary ===
findstr /c:"pass" assignment_final.txt >nul
echo.