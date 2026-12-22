$env:Path = $env:Path + ';C:\Program Files\nodejs'
Write-Host "Node version: $(node -v)"
npm ci
npm run desktop:build:win
