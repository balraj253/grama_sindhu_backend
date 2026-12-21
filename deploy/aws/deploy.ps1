# Deploys the committed backend (HEAD of the current branch) to the production API server.
# Needs the AWS CLI logged in to the Grama Sindhu AWS account (region ap-south-1).
#
#   powershell -File deploy\aws\deploy.ps1
#
# Steps: package HEAD with `git archive` -> upload to the private S3 bucket -> run server-deploy.sh on the
# server through SSM (install, build, migrate, restart). Uncommitted changes are NOT deployed.
$ErrorActionPreference = "Stop"
$env:AWS_DEFAULT_REGION = "ap-south-1"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = Resolve-Path "$here\..\.."

$dirty = git -C $repo status --porcelain --untracked-files=no
if ($dirty) { Write-Warning "You have uncommitted changes; only committed code is deployed." }

$sha = git -C $repo rev-parse --short HEAD
$tmp = Join-Path ([IO.Path]::GetTempPath()) "backend-$sha.tar.gz"
git -C $repo -c core.autocrlf=false archive --format=tar.gz -o $tmp HEAD
aws s3 cp --only-show-errors $tmp "s3://grama-sindhu-deploy-917068016103/backend/backend-$sha.tar.gz"
Remove-Item $tmp
Write-Host "uploaded $sha"

$script = Join-Path ([IO.Path]::GetTempPath()) "server-deploy-$sha.sh"
$body = [IO.File]::ReadAllText("$here\server-deploy.sh").Replace("__SHA__", $sha) -replace "`r`n", "`n"
[IO.File]::WriteAllText($script, $body, (New-Object Text.UTF8Encoding $false))
& "$here\ssm-run.ps1" $script 1800
Remove-Item $script
