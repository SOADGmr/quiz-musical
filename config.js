// Configuração pública do Quiz Musical.
//
// Para habilitar a conexão com o Spotify, informe abaixo o Client ID do
// aplicativo registrado no Spotify for Developers (https://developer.spotify.com/dashboard).
// O Client ID é um identificador público e pode permanecer neste arquivo.
// Nunca informe aqui o Client Secret: o fluxo de autorização utilizado
// (Authorization Code com PKCE) não requer segredo no navegador.
//
// A URI de redirecionamento cadastrada no painel do Spotify deve ser
// exatamente o endereço onde esta página é publicada (origem + caminho),
// por exemplo: https://usuario.github.io/quiz-musical/
// Para testes locais, cadastre também o endereço local utilizado,
// por exemplo: http://127.0.0.1:8000/
window.QUIZ_CONFIG = {
  spotifyClientId: "1d15b479d8c64620925489b4a0837bba"
};
