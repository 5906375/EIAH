# Landing institucional EIAH — resumo de validação de 11/12/2026

## Objetivo e escopo

Atualizar a apresentação institucional e o simulador demonstrativo da EIAH, preservando os estados públicos de maturidade e sem habilitar operação real.

O incremento contém 18 arquivos em `apps/site/public`: um HTML e 17 imagens WebP.

```text
index.html
agente-recepcao.webp
agente-sc.webp
pre-duimp.webp
radar.webp
urban.webp
imagens/produtos/eiah-coordinator.webp
imagens/produtos/eiah-guardian.webp
imagens/produtos/eiah-imoveis.webp
imagens/produtos/eiah-legal.webp
imagens/produtos/eiah-news.webp
imagens/produtos/imob-coleta-guiada.webp
imagens/produtos/imob-whatsapp-business.webp
imagens/produtos/marketscan.webp
imagens/produtos/oraculo-sc.webp
imagens/produtos/radar-eiah.webp
imagens/produtos/radar-pdi-portos.webp
imagens/produtos/radar-pre-duimp.webp
```

Foram preservados 16 cards, 12 fotografias da coleção e 14 jornadas demonstrativas. Imóveis contém seis cards; Marketing + Radar contém quatro, com EIAH Coordinator identificado como capacidade transversal.

## Aprovação visual

O responsável pela plataforma concedeu aprovação visual em 11/12/2026. A representação validada foi preservada.

## Validações executadas e reaproveitadas

No preflight completo e isolado foram executados com aprovação: oito testes do checker EvidenceIndex; conferência global de 1.001 referências; integridade de links documentais; higiene de arquivos rastreados/ignorados; gate do piloto com dez vitrines; e conferência de whitespace do diff.

Chromium em contexto novo confirmou os cards, imagens, ações demonstrativas e acesso às 14 jornadas. As larguras de 320, 390, 768, 1024 e 1440 px não apresentaram erros JavaScript ou rolagem horizontal indesejada. Nenhum formulário foi submetido.

Foram reaproveitados 142 resultados de testes existentes e as 14 execuções completas anteriores do simulador, no escopo preservado. As execuções completas não foram repetidas no preflight isolado: sua reutilização se apoiou na identidade do motor. Esses resultados não demonstram operação real ou cobertura de todas as funcionalidades possíveis.

## Limitações e pendências de infraestrutura

Os quatro arquivos condicionados de Legal e Oráculo não integram o incremento. `/legal/` e `/oraculo/` não foram aprovados na candidata isolada; os links foram preservados e essas rotas retornaram 404 nesse ambiente pela exclusão autorizada.

Permanecem pendentes a confirmação de propriedade e precedência das rotas, a reconciliação do pacote completo de assets e preservação das extensões existentes, além do identificador completo e da elegibilidade da versão de recuperação com seus assets e configurações. A publicação em produção permanece NO-GO.

## Preservação do Core

O incremento não altera Core, Gateway, APIs, banco de dados, workers, dependências ou workflows. O simulador é demonstrativo e não aciona runtimes operacionais. A aprovação visual e a validação local não autorizam deployment ou ativação operacional.
