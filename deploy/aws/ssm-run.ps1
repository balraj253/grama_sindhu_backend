# Runs a bash script on the Grama Sindhu API server through SSM and prints its output.
# Usage: powershell -File ssm-run.ps1 <script.sh> [timeoutSeconds]
param([string]$Script, [int]$Timeout = 900)
$ErrorActionPreference = "Stop"
$env:AWS_DEFAULT_REGION = "ap-south-1"
$instance = "i-08f0fe1fd8a5f97f6"

$body = [IO.File]::ReadAllText($Script) -replace "`r`n", "`n"
$params = @{ commands = @($body); executionTimeout = @("$Timeout") } | ConvertTo-Json -Depth 3
$tmp = New-TemporaryFile
[IO.File]::WriteAllText($tmp.FullName, $params, (New-Object Text.UTF8Encoding $false))
$cmd = aws ssm send-command --instance-ids $instance --document-name AWS-RunShellScript --parameters "file://$($tmp.FullName)" --query Command.CommandId --output text
Remove-Item $tmp.FullName

$deadline = (Get-Date).AddSeconds($Timeout + 60)
do {
  Start-Sleep 5
  $status = aws ssm get-command-invocation --command-id $cmd --instance-id $instance --query Status --output text 2>$null
} while ($status -in @("Pending", "InProgress", "Delayed", $null, "") -and (Get-Date) -lt $deadline)

$out = aws ssm get-command-invocation --command-id $cmd --instance-id $instance --output json | ConvertFrom-Json
"--- status: $($out.Status) (exit $($out.ResponseCode))"
$out.StandardOutputContent
if ($out.StandardErrorContent) { "--- stderr:"; $out.StandardErrorContent }
