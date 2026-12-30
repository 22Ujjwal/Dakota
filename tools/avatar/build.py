import bpy,sys,os,math,glob
from mathutils import Vector
P='bl_ext.user_default.mpfb.services.'
import importlib
HS=importlib.import_module(P+'humanservice').HumanService
FS=importlib.import_module(P+'faceservice').FaceService
TS=importlib.import_module(P+'targetservice').TargetService
UD=os.path.abspath('bl/extensions/.user/user_default/mpfb/data')
T=os.path.abspath('bl/extensions/user_default/mpfb/data/targets')
HAIR=os.environ.get('HAIR','short01'); SUIT=os.environ.get('SUIT','toigo_male_suit_3'); OUT=os.environ.get('OUT','dakota')
bpy.ops.wm.read_homefile(use_empty=True)
m=TS.get_default_macro_info_dict(); m.update(gender=1.0,age=0.52,muscle=0.62,weight=0.47,proportions=0.8,height=0.6); m['race']=dict(asian=0.12,caucasian=0.80,african=0.08)
h=HS.create_human(macro_detail_dict=m)
det={'head/head-oval':.35,'head/head-rectangular':.25,'chin/chin-width-incr':.25,'chin/chin-bones-incr':.45,'chin/chin-prominent-incr':.25,
'cheek/l-cheek-bones-incr':.45,'cheek/r-cheek-bones-incr':.45,'cheek/l-cheek-volume-decr':.25,'cheek/r-cheek-volume-decr':.25,
'eyes/l-eye-scale-incr':.25,'eyes/r-eye-scale-incr':.25,'mouth/mouth-angles-up':.2}
for k,v in det.items():
    p=f'{T}/{k}.target.gz'
    if os.path.exists(p): TS.load_target(h,p,weight=v,name=k.split('/')[-1])
    else: print('MISSING',k)
rig=HS.add_builtin_rig(h,'mixamo')
def add(g,t,sub=0):
    f=glob.glob(f'{UD}/{g}/*.mhclo')
    print('ASSET',g,f); return HS.add_mhclo_asset(f[0],h,asset_type=t,subdiv_levels=sub,material_type='GAMEENGINE')
add('eyes/high-poly','Eyes'); add('eyebrows/eyebrow'+os.environ.get('BROW','012'),'Eyebrows'); add('eyelashes/eyelashes01','Eyelashes'); add('teeth/teeth_base','Teeth'); add('tongue/tongue01','Tongue')
add('hair/'+HAIR,'Hair',1); add('clothes/'+SUIT,'Clothes',1)
HS.set_character_skin(glob.glob(UD+'/skins/young_caucasian_male2/*.mhmat')[0],h,skin_type='GAMEENGINE')
FS.load_targets(h,load_microsoft_visemes=False,load_meta_visemes=True,load_arkit_faceunits=True)
FS.interpolate_targets(h)
for o in bpy.data.objects:
    if o.type=='MESH': print('OBJ',o.name,len(o.data.vertices),[x.type+':'+x.name for x in o.modifiers],len(o.data.shape_keys.key_blocks) if o.data.shape_keys else 0,[s.name for s in o.material_slots])
print('KEYS',[k.name for k in h.data.shape_keys.key_blocks if k.value==0])
print('BONES',[b.name for b in rig.data.bones])
bpy.ops.file.pack_all()
bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(OUT+'.blend'))
# preview
hd=rig.matrix_world@rig.data.bones['mixamorig:Head'].head_local; print('HEAD',hd)
s=bpy.context.scene
def look(loc,tgt,lens,name):
    c=bpy.data.cameras.new(name);o=bpy.data.objects.new(name,c);s.collection.objects.link(o);o.location=loc;o.rotation_euler=(Vector(tgt)-Vector(loc)).to_track_quat('-Z','Y').to_euler();c.lens=lens;s.camera=o
    s.render.filepath=os.path.abspath(OUT+'_'+name+'.png');bpy.ops.render.render(write_still=True)
def light(loc,e,sz,col=(1,1,1)):
    l=bpy.data.lights.new('l','AREA');l.energy=e;l.size=sz;l.color=col;o=bpy.data.objects.new('l',l);s.collection.objects.link(o);o.location=loc;o.rotation_euler=(Vector(hd)-Vector(loc)).to_track_quat('-Z','Y').to_euler()
light(hd+Vector((-1.2,-1.6,.8)),60,1);light(hd+Vector((1.5,-.6,.3)),20,1);light(hd+Vector((.8,1.5,.8)),80,1)
s.world=bpy.data.worlds.new('w');s.render.engine='BLENDER_EEVEE';s.render.resolution_x=700;s.render.resolution_y=800;s.view_settings.view_transform='AgX'
look(hd+Vector((0,-1.25,.1)),hd+Vector((0,0,.03)),55,'front');look(hd+Vector((.95,-1.0,.1)),hd+Vector((0,0,.0)),50,'three')
