# Nexo Ops 1.0.1

Correções incluídas neste patch:

- Resolução centralizada de nomes, priorizando dados manuais, VCF e nomes já salvos antes dos dados do WhatsApp.
- Atualização de nomes recebidos por `contacts.upsert`, `contacts.update`, `messages.upsert` e sincronização de histórico, com persistência por conta.
- Rotina auditável **Sincronizar nomes** e apresentação amigável para identidades sem nome disponível.
- Normalização de telefones brasileiros sem DDI para equivaler ao formato `+55`, mantendo números explicitamente internacionais.
- Envio de áudio da Central de Conversas pelo `PrivateMessageSender` existente, com validação de MIME/base64, distinção entre áudio comum e PTT, e registro no histórico.
- Prévia do áudio com arquivo, tamanho e duração quando o navegador disponibilizar os metadados.

O patch não requer migration e não deve apagar volumes, contatos, campanhas ou autenticação do WhatsApp.
