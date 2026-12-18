@echo off
cd /d "C:\Users\asifg\Desktop\Department_Management_System\server"
node --test "tests\integration\assignmentScope.int.mjs" > assignment_output.txt 2>&1
findstr /c:"✖" assignment_output.txt > failures.txt 2>nul || echo no failures found
echo.
echo === Failures ===
type failures.txt
echo.
echo === Test summary ===
findstr /c:"pass" assignment_output.txt >nul
findstr /c:"fail" assignment_output.txt >nul
echo Tests run: %DATE% %TIME%