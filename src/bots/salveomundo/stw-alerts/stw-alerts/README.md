# stw-alerts

Alertas de missão do **Salve o Mundo** (Fortnite) em TypeScript puro: transformar a resposta da Epic em uma lista
pronta para a tela, com filtros, ordem e nomes legíveis.

- **Autocontido:** não importa nada do resto do app (nem React, nem i18n, nem rede). Para reusar em outro projeto,
  copie esta pasta inteira. Roda em Node, navegador e React Native.
- **Funções puras:** mesma entrada, mesma saída; nunca alteram a lista recebida.
- **Sem segredos:** o módulo não busca nada. Quem chama a Epic (e guarda a conta) é o servidor (`api/pve.js`).

## Fluxo

```
servidor:  world/info (Epic) ──compactWorldInfo──▶ CompactWorld  (JSON ~78 KB em vez de ~2,5 MB)
cliente:   JSON ──parseAlerts──▶ AlertsSnapshot ──listAlerts──▶ lista para a tela
```

## Exemplo

```ts
import { listAlerts, parseAlerts, summarizeAlerts, describeAlert, describeMission, describeReward, fillVars } from './stw-alerts';

const snapshot = parseAlerts(await (await fetch('/api/pve')).json());

// Só os alertas de V-Bucks em Plankerton, na ordem de destaque:
for (const alert of listAlerts(snapshot.alerts, { region: 'Plankerton', reward: 'vbucks' })) {
  const mission = describeMission(alert.mission); // 'Retrieve the Data' (vazio = tipo desconhecido)
  const kind = describeAlert(alert.category).label; // 'Mega alert · Mini-boss'
  const rewards = alert.rewards.map((r) => {
    const info = describeReward(r.item);
    return `${r.qty}× ${fillVars(info.label, info.vars)}`; // '50× V-Bucks'
  });
  console.log(alert.region, kind, mission, rewards.join(', '));
}

summarizeAlerts(snapshot.alerts); // { total, miniboss, vbAlerts, vbTotal }
```

## API

| Função | Para quê |
| --- | --- |
| `compactWorldInfo(world, now?)` | Servidor: `world/info` da Epic → `CompactWorld`. Lança erro se não sobra nenhum alerta. |
| `parseAlerts(json)` | Cliente: valida o JSON de rede → `AlertsSnapshot`. Descarta alerta inválido; lança se nada serve. |
| `listAlerts(alerts, { region, reward, category, sort })` | Filtra e ordena. Padrão: V-Bucks, mega alerta, mini-chefe, tempestade. |
| `summarizeAlerts(alerts)` | Totais do dia (alertas, mini-chefes, V-Bucks). |
| `countByReward(alerts, kinds)` | Contagem por tipo de recompensa (chips "V-Bucks (3)"). |
| `describeReward / describeAlert / describeMission` | Nomes legíveis (em inglês, como no jogo). Desconhecido = rótulo vazio. |
| `fillVars(label, vars)` | Preenche `{rarity}`, `{class}`… dos rótulos. |
| `matchesReward`, `hasMiniboss`, `sortAlerts`, `vbucksOf`, `rewardKinds` | Peças menores usadas pelas de cima. |

## Decisões de projeto

- **Rótulos em inglês e sem tradução** (pedido do Lucas): quem quiser traduzir usa o `label` como chave.
- **Não inventamos nomes:** código que não está nas tabelas de `describe.ts` volta com rótulo vazio.
  Os nomes vieram dos códigos e da memória do jogo e **não foram conferidos dentro do jogo**.
- **Falhar alto:** `compactWorldInfo` e `parseAlerts` lançam erro quando o resultado seria uma lista vazia,
  para a tela mostrar "tente de novo" em vez de guardar vazio em cache.
- **Cópia em JavaScript:** a função da Vercel (`api/_pve.js`) não importa TypeScript e tem a sua própria cópia de
  `compactWorldInfo`. O teste `e2e/unit.stw-alerts.spec.js` compara as duas; mexeu numa, mexa na outra.
- **Novo tipo de recompensa ou missão:** uma linha na tabela de `describe.ts` + um caso no teste.

## Testes e tipos

```
npx playwright test e2e/unit.stw-alerts.spec.js   # lógica pura, roda em segundos
```
