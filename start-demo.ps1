<#
    One-command start for the CleanShift demo on Windows.

        powershell -ExecutionPolicy Bypass -File start-demo.ps1

    Assumes MySQL/MariaDB is already running (XAMPP: start MySQL first).
    Opens two terminals: the PHP API on :8080 and the Vite dev server on :5173.
#>

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

Write-Host 'CleanShift demo' -ForegroundColor Cyan
Write-Host ('-' * 40)

if (-not (Test-Path (Join-Path $root '.env'))) {
    Copy-Item (Join-Path $root '.env.example') (Join-Path $root '.env')
    Write-Host 'Created .env from .env.example'
}

Write-Host 'Setting up the database...'
php (Join-Path $root 'database\setup.php')

Write-Host 'Starting the PHP API on http://127.0.0.1:8080 ...'
Start-Process powershell -ArgumentList @(
    '-NoExit', '-Command',
    "Set-Location '$root'; php -S 127.0.0.1:8080 -t backend/public backend/public/router.php"
)

$frontend = Join-Path $root 'frontend'
if (-not (Test-Path (Join-Path $frontend 'node_modules'))) {
    Write-Host 'Installing front-end dependencies...'
    Push-Location $frontend; npm install; Pop-Location
}

Write-Host 'Starting the front end on http://localhost:5173 ...'
Start-Process powershell -ArgumentList @(
    '-NoExit', '-Command',
    "Set-Location '$frontend'; npm run dev"
)

Write-Host ''
Write-Host 'Open http://localhost:5173 and sign in as hanna@cleanshift.example / demo1234' -ForegroundColor Green
