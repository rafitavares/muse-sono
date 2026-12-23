# Muse Sono

Rastreador de sono para a faixa Muse S Athena que roda no navegador do celular. Sem servidor: os dados ficam no aparelho.

**Abrir:** https://rafitavares.github.io/muse-sono/

- iPhone: navegador [Bluefy](https://apps.apple.com/app/id1492822055) (o Safari não acessa Bluetooth). Bloqueio Automático em "Nunca".
- Android ou Mac: Google Chrome.

## O que registra

Fases do sono (EEG), posição da cabeça, ronco e quem roncou, pulso, SpO₂ estimado, respiração, movimento, possíveis pausas respiratórias e o que foi usado na noite (chapa, strip nasal, CPAP etc.). Cada noite gera um relatório com destaques e linha do tempo; a aba Comparar mostra as noites com e sem cada recurso.

## Limites

É uma estimativa pessoal, **não é um dispositivo médico**. As regras foram testadas com sinais sintéticos, não contra polissonografia. O SpO₂ parte de uma base assumida (97%) ou da leitura de um oxímetro. Não mude tratamento, inclusive CPAP, com base neste app.

## Desenvolvimento

```
npm test                                  # sinais e análise, contra gabarito
node test/e2e.mjs "" /tmp cal|rec|demo    # Chrome real com uma Muse simulada (macOS)
python3 tools/capturar.py                 # grava 60 s de pacotes reais da faixa
```

`js/muse.js` Bluetooth e decodificador · `js/signals.js` medidas ao vivo · `js/audio.js` microfone · `js/analysis.js` análise da noite · `js/store.js` armazenamento · `js/charts.js` gráficos · `js/app.js` telas

O formato dos pacotes segue o server.py original e o projeto [OpenMuse](https://github.com/DominiqueMakowski/OpenMuse).
