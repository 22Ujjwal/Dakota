# Building the avatar

`public/models/dakota.bin` holds Dakota's skinned surface, 66 face shapes and about 200,000 coloured points. It is generated in Blender from public-domain (CC0) MakeHuman assets.

1. Install Blender 4.2 or later and the [MPFB](https://extensions.blender.org/add-ons/mpfb/) extension.
2. From [MakeHuman asset packs](https://static.makehumancommunity.org/assets/assetpacks.html), unpack `makehuman_system_assets`, `suits01`, `faceunits01` and `visemes02` into MPFB's user data folder.
3. Run this folder's scripts from a working directory whose `bl/` is your `BLENDER_USER_RESOURCES`:

```bash
export BLENDER_USER_RESOURCES=$PWD/bl
blender -b -P build.py                                  # writes dakota.blend
BIN=dakota.bin blender -b dakota.blend -P export.py     # writes the model
```

`HAIR`, `BROW` and `SUIT` choose other assets. `N` sets the number of points.
