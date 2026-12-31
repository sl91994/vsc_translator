{
  description = "VS Code extension that translates code comments";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";

  outputs =
    { nixpkgs, ... }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
      # Evaluates `f` once per supported system with that system's package set.
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      devShells = forAllSystems (
        pkgs:
        let
          # Tools needed to build, check and package the extension.
          basePackages = [
            pkgs.nodejs_24
            pkgs.vsce
            pkgs.actionlint
            pkgs.nixfmt
          ];
        in
        {
          default = pkgs.mkShellNoCC { packages = basePackages; };
        }
        // pkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux {
          # Adds an editor and a virtual display. Kept separate because it is a large download.
          # VSCodium is used since prebuilt VS Code archives do not run on NixOS and the
          # official package is unfree.
          integration = pkgs.mkShellNoCC {
            packages = basePackages ++ [ pkgs.xvfb-run ];
            VSCODE_EXECUTABLE = "${pkgs.vscodium}/lib/vscode/codium";
          };
        }
      );

      formatter = forAllSystems (pkgs: pkgs.nixfmt);
    };
}
