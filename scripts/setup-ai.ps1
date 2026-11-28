param(
  [string]$ModelId = "onnx-community/Qwen2.5-0.5B-Instruct"
)

$ErrorActionPreference = "Stop"
$env:LOCAL_AI_MODEL_ID = $ModelId
$env:LOCAL_AI_MODEL_DIR = (Join-Path (Get-Location) ".runtime\ai-models")
$env:LOCAL_AI_DTYPE = "q4f16"
New-Item -ItemType Directory -Force -Path $env:LOCAL_AI_MODEL_DIR | Out-Null
Push-Location (Join-Path (Get-Location) "orchestrator")
try {
  node --input-type=module -e "import { mkdir } from 'node:fs/promises'; import { pipeline, env } from '@huggingface/transformers'; await mkdir(process.env.LOCAL_AI_MODEL_DIR,{recursive:true}); env.allowRemoteModels=true; env.allowLocalModels=true; env.useFSCache=true; await pipeline('text-generation',process.env.LOCAL_AI_MODEL_ID,{dtype:process.env.LOCAL_AI_DTYPE,cache_dir:process.env.LOCAL_AI_MODEL_DIR}); console.log('Modelo local pronto: '+process.env.LOCAL_AI_MODEL_ID);"
  if ($LASTEXITCODE -ne 0) { throw "Falha ao preparar o modelo local." }
} finally {
  Pop-Location
}
