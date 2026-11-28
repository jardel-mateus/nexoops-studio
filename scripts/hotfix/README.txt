NEXO OPS — HOTFIX DE NOMES 1.0.3.1

Uso de campo
1. Extraia a pasta completa do ZIP.
2. Clique duas vezes em APLICAR_HOTFIX.bat e aceite a confirmação do Windows.
3. Aguarde a validação dos serviços. O dashboard será aberto ao concluir.

O hotfix atende somente a reconciliação de nomes de contatos e a atualização por VCF.
Não importa contatos sem o usuário escolher o arquivo e confirmar a importação.
Um arquivo VCF real continua necessário para validar nomes/deduplicação com dados da conta.

Antes de alterar arquivos ou imagens, o processo:
- exige exatamente a versão 1.0.2 RC1;
- valida o projeto/serviços e o compose ativo;
- grava backup protegido em C:\ProgramData\NexoOps\backups;
- valida um pg_dump real do PostgreSQL;
- copia e verifica os arquivos atuais de autenticação WhatsApp;
- registra os IDs reais das imagens usadas para permitir rollback.

Na aplicação, apenas Orchestrator e Dashboard são atualizados/reiniciados.
PostgreSQL e Redis não são parados, recriados ou atualizados.
O marcador de bootstrap permanece em 1.0.2 para impedir seed/migração deste hotfix.
O estado de autenticação WhatsApp não é apagado, recriado nem desconectado manualmente.
Durante a troca do Orchestrator, a conexão pode reconectar por alguns instantes.

Para desfazer a última aplicação validada, clique em REVERTER_HOTFIX.bat.
O rollback não restaura um dump antigo sobre dados novos: banco e sessões ficam intactos.
Se a validação automática falhar, os arquivos/imagens anteriores são restaurados automaticamente.

Log técnico sem conteúdo de segredos:
C:\ProgramData\NexoOps\logs\hotfix-nomes-1.0.3.1.log

O VCF real não acompanha este ZIP. Até realizar uma importação com dados autorizados,
a validação de nomes reais permanece pendente.
