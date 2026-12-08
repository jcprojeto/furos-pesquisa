# JC PROJETO — Pesquisa Mineral (App Android)

## Como gerar o APK (sem instalar nada no computador)
1. Crie uma conta gratuita em github.com e um repositório novo (pode ser privado).
2. Envie todo o conteúdo desta pasta para o repositório (botão "Add file > Upload files", arraste tudo, inclusive a pasta `.github`).
3. Abra a aba **Actions**. O processo "Gerar APK" roda sozinho (~5 min).
4. Ao terminar, clique na execução e baixe **FurosPesquisa-apk** (zip com o `app-debug.apk`).
5. Copie o APK para o celular e instale (permita "instalar apps de fontes desconhecidas").

## Alternativa: Android Studio
`npm install` → `npx cap sync android` → abra a pasta `android` no Android Studio → Build > Build APK.

## Funções
- Mapa com satélite / topográfico / ruas e posição GPS em tempo real (lat/long e UTM).
- Criar furo: pela posição GPS, tocando no mapa, ou digitando coordenadas (Lat/Long ou UTM SIRGAS2000/WGS84).
- Importar KML, KMZ, GPX, GTM (GPS TrackMaker) e TXT/CSV (`nome;lat;lon` ou `nome;E;N;fuso;S`). Exportar KML e GPX.
- Diâmetro padrão 3", alterável (2" a 12" ou qualquer valor). Azimute e inclinação.
- Cada metro: material, descrição, recuperação, cor, fotos da câmera ou galeria.
- Aba Fotos com busca pelo nome do furo.
- 3D: baixa o relevo (modelo de elevação SRTM ~30 m) + imagem de satélite pela internet, mostra o furo com cada metro colorido; tocar num metro abre o painel à direita para ver/alterar fotos.
- Dados ficam salvos no celular (funciona offline no campo). Use "Backup" para salvar tudo num arquivo.
