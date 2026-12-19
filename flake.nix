{
  description = "Vienna: its development environment, and building plugins for it";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    systems.url = "github:nix-systems/default";
  };

  outputs =
    {
      self,
      nixpkgs,
      systems,
    }:
    let
      eachSystem = nixpkgs.lib.genAttrs (import systems);

      # A Bun project's node_modules, fetched by its bun.lock: a
      # fixed-output derivation, so `hash` pins what it fetches. Lifecycle
      # scripts aren't run. Workspace links (to the project's own folders)
      # are kept as they are, and resolve once copied back into it.
      bunModules =
        {
          pkgs,
          pname,
          version,
          src,
          hash,
        }:
        pkgs.stdenvNoCC.mkDerivation {
          pname = "${pname}-node-modules";
          inherit version src;
          nativeBuildInputs = [ pkgs.bun ];
          dontConfigure = true;
          buildPhase = ''
            runHook preBuild
            export HOME=$TMPDIR
            bun install --frozen-lockfile --ignore-scripts --no-progress
            rm -rf node_modules/.cache
            runHook postBuild
          '';
          installPhase = ''
            runHook preInstall
            mkdir -p $out
            cp -R node_modules $out/
            runHook postInstall
          '';
          dontFixup = true;
          outputHashMode = "recursive";
          outputHashAlgo = "sha256";
          outputHash = hash;
        };

      # A Vienna plugin, built: the folder Vienna fetches it from (its
      # plugin.json, a classic script for each it names, its own pinned
      # resources). By @aufbau/vienna-plugin's reference builder, run from
      # this flake's source, so the plugin needn't depend on it to build.
      # It may import @aufbau/vienna-plugin and @aufbau/vienna-project:
      # they're put in its node_modules, from this flake's source.
      #
      #   vienna.lib.buildPlugin {
      #     inherit pkgs;
      #     pname = "typst";
      #     src = ./.;
      #     depsHash = "sha256-…";   # null if it has no dependencies
      #   }
      buildPlugin =
        {
          pkgs,
          src,
          pname ? "vienna-plugin",
          version ? "0.0.0",
          depsHash ? null,
          # Where in `src` its plugin.json is.
          dir ? ".",
          minify ? true,
        }:
        let
          modules =
            if depsHash == null then
              null
            else
              bunModules {
                inherit
                  pkgs
                  pname
                  version
                  src
                  ;
                hash = depsHash;
              };
        in
        pkgs.stdenvNoCC.mkDerivation {
          inherit pname version src;
          nativeBuildInputs = [ pkgs.bun ];
          dontConfigure = true;
          buildPhase = ''
            runHook preBuild
            export HOME=$TMPDIR
            ${pkgs.lib.optionalString (modules != null) ''
              cp -R ${modules}/node_modules node_modules
              chmod -R u+w node_modules
            ''}
            # Vienna's own packages, as this flake has them: they aren't
            # on npm, so a plugin's package.json doesn't name them.
            mkdir -p node_modules/@aufbau
            rm -rf node_modules/@aufbau/vienna-plugin node_modules/@aufbau/vienna-project
            cp -R ${self}/packages/plugin node_modules/@aufbau/vienna-plugin
            cp -R ${self}/packages/project node_modules/@aufbau/vienna-project
            chmod -R u+w node_modules
            bun ${self}/packages/plugin/src/cli.ts build ${dir} $out \
              ${pkgs.lib.optionalString (!minify) "--no-minify"}
            runHook postBuild
          '';
          dontInstall = true;
          dontFixup = true;
        };
    in
    {
      lib = { inherit buildPlugin; };

      packages = eachSystem (
        system:
        let
          pkgs = import nixpkgs { inherit system; };
          version = "0.0.0";
          modules = bunModules {
            inherit pkgs version;
            pname = "vienna";
            src = self;
            # Update when bun.lock changes: set it to pkgs.lib.fakeHash,
            # build, and take the hash Nix says it got (left as it was,
            # Nix may reuse what it has under the old one).
            hash = "sha256-LP0mupv06kugDIPlZUkygyo6Q5OnHFeg0hoitlBx4qs=";
          };
        in
        {
          # Vienna's own plugins, as the site serves them: plugins/<name>/.
          plugins = pkgs.stdenvNoCC.mkDerivation {
            pname = "vienna-plugins";
            inherit version;
            src = self;
            nativeBuildInputs = [ pkgs.bun ];
            dontConfigure = true;
            buildPhase = ''
              runHook preBuild
              export HOME=$TMPDIR
              cp -R ${modules}/node_modules node_modules
              chmod -R u+w node_modules
              bun -e 'const { buildPlugins } = await import("./scripts/plugins.ts"); await buildPlugins(process.env.out);'
              runHook postBuild
            '';
            dontInstall = true;
            dontFixup = true;
          };
        }
      );

      devShells = eachSystem (
        system:
        let
          pkgs = import nixpkgs { inherit system; };
        in
        {
          default = pkgs.mkShell {
            packages = with pkgs; [
              bun
              nodejs_22
              git
              typescript-language-server
            ];
          };
        }
      );
    };
}
