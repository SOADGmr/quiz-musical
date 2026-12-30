# Quiz Musical

Aplicativo web progressivo (PWA) de teste de conhecimento musical. As perguntas são geradas a partir da fonte escolhida pelo jogador:

- playlists da conta do Spotify do jogador;
- artistas mais ouvidos e faixas mais ouvidas do jogador no Spotify;
- um artista informado manualmente, sem necessidade de conta.

Não há catálogo de músicas embutido no aplicativo. O nome "Quiz Musical" é provisório.

## Estrutura

- `index.html` — estrutura das telas.
- `styles.css` — apresentação visual.
- `app.js` — lógica do jogo, integração com o Spotify e busca de artistas.
- `config.js` — configuração pública, incluindo o Client ID do Spotify.
- `manifest.webmanifest` — manifesto do aplicativo instalável.
- `sw.js` — service worker, responsável apenas pelo cache da interface.
- `icons/` — ícones do aplicativo (192 × 192 e 512 × 512).

## Como executar localmente

Sirva a pasta com qualquer servidor HTTP estático. Exemplo com Python:

```bash
cd quiz-musical-pwa
python3 -m http.server 8000
```

Em seguida, acesse `http://127.0.0.1:8000/` no navegador. A busca manual de artista funciona imediatamente. A conexão com o Spotify requer a configuração descrita adiante.

Observação: abrir o arquivo `index.html` diretamente pelo sistema de arquivos (`file://`) não é recomendado, pois o service worker, a instalação como aplicativo e o redirecionamento do Spotify requerem HTTP ou HTTPS.

## Como publicar no GitHub Pages

Estes são os passos de publicação, para execução manual quando houver decisão de publicar:

1. Crie um repositório no GitHub, por exemplo `quiz-musical`.
2. Envie todos os arquivos desta pasta para a raiz do repositório (ou para a pasta configurada como fonte do Pages).
3. No repositório, acesse **Settings → Pages** e selecione a branch principal como fonte de publicação.
4. Aguarde a publicação e acesse o endereço gerado, no formato `https://usuario.github.io/quiz-musical/`.
5. Cadastre esse endereço exato como URI de redirecionamento no painel do Spotify (ver seção seguinte) e informe o Client ID em `config.js`.

O código publicado no GitHub Pages é público. Por esse motivo, nenhum segredo deve ser incluído nos arquivos: o fluxo de autorização do Spotify utilizado (Authorization Code com PKCE) não requer Client Secret no navegador, e o token de acesso de cada jogador permanece apenas no navegador dele.

## Configuração do aplicativo no Spotify

1. Acesse o [Spotify for Developers](https://developer.spotify.com/dashboard) e crie um aplicativo.
2. Copie o **Client ID** e informe-o em `config.js`, no campo `spotifyClientId`.
3. Nas configurações do aplicativo, cadastre as URIs de redirecionamento exatas:
   - uso local: `http://127.0.0.1:8000/`
   - uso publicado: `https://usuario.github.io/quiz-musical/` (substitua pelo endereço real)
4. Não informe o Client Secret em nenhum arquivo deste projeto.

Escopos solicitados ao jogador:

- `playlist-read-private` — leitura das playlists privadas;
- `playlist-read-collaborative` — leitura das playlists colaborativas;
- `user-top-read` — leitura dos artistas e faixas mais ouvidos;
- `user-library-read` — leitura da biblioteca do jogador.

Enquanto o aplicativo estiver em modo de desenvolvimento no painel do Spotify, somente usuários cadastrados manualmente no painel poderão conectar suas contas. A abertura para o público em geral requer a solicitação de cota estendida ao Spotify, com revisão própria.

## Limitações conhecidas

- O Spotify não fornece mais, para aplicativos novos, os trechos de áudio de 30 segundos (preview) pela API. Por esse motivo, para faixas vindas do Spotify, o trecho é localizado sob demanda em fonte oficial de previews (iTunes Search), com validação de semelhança de título e artista antes da aceitação.
- Faixas sem preview correspondente são desconsideradas na partida, e a quantidade de faixas indisponíveis é informada ao jogador.
- O casamento de preview pode, em casos raros, associar uma versão diferente da faixa (por exemplo, uma gravação ao vivo). A validação de semelhança reduz esse risco, mas não o elimina.
- A busca manual de artista utiliza a iTunes Search API, que possui limite aproximado de requisições por minuto. Buscas repetidas em sequência rápida podem ser temporariamente recusadas pela fonte.
- O aplicativo não possui servidor próprio. Os dados do Spotify permanecem no navegador do jogador durante a sessão; o token de acesso é mantido apenas no armazenamento de sessão e é descartado ao fechar a aba.

## Nota sobre direitos

Os trechos de áudio são previews oficiais reproduzidos diretamente da fonte, sem download, sem cópia e sem armazenamento em cache no dispositivo. O service worker armazena exclusivamente os arquivos da interface do aplicativo.

Este projeto, na forma atual, destina-se a uso pessoal e a testes. A exploração comercial (cobrança, publicidade ou distribuição ampla) exige fonte de áudio e de capas devidamente licenciada para essa finalidade, bem como observância dos termos das plataformas utilizadas. Letras de músicas não são utilizadas pelo aplicativo.
