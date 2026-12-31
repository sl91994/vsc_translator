# vsc_translator

Visual Studio Code の拡張機能です．
あらゆる言語におけるコメントを翻訳し，英語ネイティブではないエンジニアでも開発を円滑に行えるようにするツールです．

- **設計書:** [DESIGN.md](DESIGN.md)

## 開発方法

[Nix](https://nixos.org/) (flakes を有効にしたもの) が必要です．direnv を使っている場合は，`direnv allow` を実行すると `nix develop` を省略できます．

```sh
nix develop          # 開発環境に入る
npm ci               # 依存パッケージを導入する
npm run build        # ビルドする
npm test             # 単体テスト
npm run lint         # 静的検査
npm run typecheck    # 型検査
npm run format       # 整形
npm run package      # 配布用の .vsix を作る
```

VS Code でこのフォルダを開いて `F5` を押すと，拡張機能を読み込んだウィンドウが開きます．

エディタを起動する統合テストは，専用の環境で実行します (初回は VSCodium をダウンロードします)．

```sh
nix develop .#integration -c xvfb-run -a npm run test:integration
```
