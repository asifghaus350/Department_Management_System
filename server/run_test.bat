@echo off
cd /d "C:\Users\asifg\Desktop\Department_Management_System\server"
node --test "tests\integration\coursework.int.mjs" > coursework_test.txt 2>&1
echo.
echo === Failures ===
findstr /c:"✖" coursework_test.txt > failures.txt 2>nul || echo no failures
type failures.txt