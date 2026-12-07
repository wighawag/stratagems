{
  description = "The game packaged for a LAN box (github:wighawag/ethereum-lan-node): nix build .#lan";

  # This game's own: the templates it grows from carry no flake. It only
  # packages the game for an ethereum-lan-node box, and even that is
  # ethereum-lan-node's: lib.mkRockethGame builds it, from this repo, the pnpm
  # hash in nix/pnpm-deps.hash and the "lan" field of package.json (see its
  # README, "A game from the template tree"). Node and pnpm are deliberately
  # NOT provided as a devshell: the template tree leaves them to the host.

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    ethereum-lan-node = {
      url = "github:wighawag/ethereum-lan-node";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    {
      self,
      nixpkgs,
      ethereum-lan-node,
    }:
    let
      system = "x86_64-linux";
      pkgs = nixpkgs.legacyPackages.${system};
    in
    {
      # x86_64-linux only, as the box is.
      packages.${system} = {
        lan = ethereum-lan-node.lib.mkRockethGame pkgs {
          src = self;
          rev = self.shortRev or self.dirtyShortRev or "unknown";
        };
      };
    };
}
