# Dakota -> compact binary: skinned vertices, sparse face shapes, coloured surface points.
import bpy,sys,os,json,struct,numpy as np
N=int(os.environ.get('N','230000')); OUT=os.environ['BIN']
rng=np.random.default_rng(7)
h=bpy.data.objects['Human']; rig=[o for o in bpy.data.objects if o.type=='ARMATURE'][0]
bones=[b for b in rig.data.bones]; bi={b.name:i for i,b in enumerate(bones)}
yup=lambda a: np.stack([a[...,0],a[...,2],-a[...,1]],-1)
SKIPK=('viseme_sil',)
kinds={'Human':0,'eyebrow':5,'eyelash':6,'high-poly':1,'short':2,'teeth':3,'suit':4,'tongue':7}
def kind(n):
    if n=='Human': return 0
    for k,v in kinds.items():
        if k!='Human' and k in n: return v
def img_of(ob):
    best=None
    for nd in ob.material_slots[0].material.node_tree.nodes:
        if nd.type=='TEX_IMAGE' and nd.image:
            nm=nd.image.name.lower()
            if 'norm' in nm or 'spec' in nm or 'bump' in nm or '_ao' in nm: continue
            best=nd.image
    w,hh=best.size; px=np.empty(w*hh*4,np.float32); best.pixels.foreach_get(px); print('IMG',ob.name,best.name,w,hh); px=px.reshape(hh,w,4)
    if 'suit' in ob.name:
        def box(m,r):
            for ax in (0,1):
                c=np.cumsum(np.pad(m,[(r+1,r) if a==ax else (0,0) for a in (0,1)],mode='edge'),axis=ax); n=m.shape[ax]
                m=(np.take(c,np.arange(2*r+1,2*r+1+n),ax)-np.take(c,np.arange(n),ax))/(2*r+1)
            return m
        red=((px[...,0]>px[...,2]*1.25)&(px[...,0]>.25)).astype(np.float32); tie=box(red,14)>.12
        L=px[...,:3].mean(2); dark=(box((L<.42).astype(np.float32),10)>.5)&~tie
        cloth=np.array([.075,.095,.165]); l=box(np.where(dark,L,.1),6)
        px[dark,:3]=cloth*(.8+.35*np.clip(l[dark]/max(l[dark].mean(),1e-3),.5,1.6)[:,None])
        px[tie,:3]=np.array([.125,.15,.215])
    return px
V=[];NO=[];BI=[];BW=[];TR=[];K=[];PTS=[];keys={};base=0;VC=[]
for ob in [o for o in bpy.data.objects if o.type=='MESH']:
    k=kind(ob.name); me=ob.data
    if k in(2,4):
        for md in ob.modifiers: md.show_viewport=(md.type=='SUBSURF')
        ob.modifiers['Subdivision'].levels=1
        me=bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()),preserve_all_data_layers=True,depsgraph=bpy.context.evaluated_depsgraph_get())
    n=len(me.vertices)
    kb=me.shape_keys.key_blocks if me.shape_keys else None
    co=np.empty(n*3); 
    def kc(x):
        a=np.empty(n*3); x.data.foreach_get('co',a); return a.reshape(-1,3)
    if kb:
        b0=kc(kb[0]); co=b0.copy()
        for x in kb[1:]:
            if x.value: co+= (kc(x)-b0)*x.value
    else:
        me.vertices.foreach_get('co',co); co=co.reshape(-1,3); b0=co
    mw=np.array(rig.matrix_world.inverted()@ob.matrix_world); co=co@mw[:3,:3].T+mw[:3,3]
    # visible vertices
    keep=np.ones(n,bool); gi={g.index:g.name for g in ob.vertex_groups}
    if k==0:
        vis=np.zeros(n,bool); dele=np.zeros(n,bool)
        for v in me.vertices:
            for g in v.groups:
                nm=gi[g.group]
                if nm=='body': vis[v.index]=True
                if nm.startswith('Delete'): dele[v.index]=True
        keep=vis&~dele
    keep&=co[:,2]>0.93
    w=np.zeros((n,4)); ix=np.zeros((n,4),int)
    for v in me.vertices:
        gs=sorted([(g.weight,bi[gi[g.group]]) for g in v.groups if gi[g.group] in bi],reverse=True)[:4]
        s=sum(a for a,_ in gs) or 1
        for j,(a,b) in enumerate(gs): w[v.index,j]=a/s; ix[v.index,j]=b
        if not gs: w[v.index,0]=1; ix[v.index,0]=bi['mixamorig:Head']
    if k==4:
        from mathutils.kdtree import KDTree
        D=np.zeros((n,len(bones)))
        for j in range(4): np.add.at(D,(np.arange(n),ix[:,j]),w[:,j])
        kd=KDTree(n)
        for i in range(n): kd.insert(co[i],i)
        kd.balance(); nb=[[i for _,i,_ in kd.find_n(co[q],60)] for q in range(n)]; nb=np.array(nb)
        for _ in range(6): D=D[nb].mean(1)
        ix=np.argsort(-D,axis=1)[:,:4]; w=np.take_along_axis(D,ix,1); w/=w.sum(1,keepdims=True)
    me.calc_loop_triangles(); t=np.array([lt.vertices[:] for lt in me.loop_triangles]); tl=np.array([lt.loops[:] for lt in me.loop_triangles])
    ok=keep[t].all(1); t=t[ok]; tl=tl[ok]
    uv=np.empty(len(me.loops)*2); me.uv_layers.active.data.foreach_get('uv',uv); uv=uv.reshape(-1,2)
    used=np.unique(t); rm=-np.ones(n,int); rm[used]=np.arange(len(used))
    fn=np.cross(co[t[:,1]]-co[t[:,0]],co[t[:,2]]-co[t[:,0]]); vn=np.zeros((n,3))
    for j in range(3): np.add.at(vn,t[:,j],fn)
    vn/=np.linalg.norm(vn,axis=1,keepdims=True)+1e-12
    V.append(yup(co[used])); NO.append(yup(vn[used])); BI.append(ix[used]); BW.append(w[used]); K.append(np.full(len(used),k))
    if kb:
        for x in kb[1:]:
            if x.value or x.name in SKIPK or x.name.startswith('$') : continue
            d=(kc(x)-b0)@mw[:3,:3].T; d=d[used]; m=np.linalg.norm(d,axis=1)>2e-5
            if m.any(): keys.setdefault(x.name,[]).append((np.nonzero(m)[0]+base,yup(d[m])))
    # surface points
    if k==1:
        uu=uv[tl].mean(1)%1; imx=img_of(ob); al=imx[(uu[:,1]*(imx.shape[0]-1)).astype(int),(uu[:,0]*(imx.shape[1]-1)).astype(int),3]
        ok=al>.5; t=t[ok]; tl=tl[ok]; fn=fn[ok]
    area=np.linalg.norm(fn,axis=1)/2; cen=co[t].mean(1); dens=np.ones(len(t))
    im=img_of(ob); H,W=im.shape[:2]
    if k==0:
        face=(cen[:,2]>1.60)&(cen[:,1]<-0.06); head=cen[:,2]>1.50; dens[head]=5; dens[face]=16; dens[~head]=5
        # features: eyelids and lips get the most points
        nf=np.abs(vn[t].mean(1)[:,1]); 
    dens*= {0:1,1:26,2:17,3:5,4:1.5,5:420,6:80,7:3}[k]
    PTS.append((area*dens,t,tl,uv,im,k,rm,base))
    ts=t
    if k==2: ha=im[(uv[tl][:,:,1]%1*(H-1)).astype(int),(uv[tl][:,:,0]%1*(W-1)).astype(int),3].mean(1); ts=t[ha>.72]
    TR.append(rm[ts]+base); base+=len(used)
    # vertex colour
    lv=np.zeros((n,2)); li=np.empty(len(me.loops),int); me.loops.foreach_get('vertex_index',li); lv[li]=uv
    c=im[np.clip((lv[used,1]%1*H).astype(int),0,H-1),np.clip((lv[used,0]%1*W).astype(int),0,W-1)]; VC.append(c)
tot=sum(p[0].sum() for p in PTS); out=[]
def grade(c,k):
    c=c.copy()
    if k==4:
        pass
    if k==2: l=(c@[.3,.6,.1])[:,None]; c=l*np.array([.92,.62,.42])*1.05
    if k==1: c=np.clip(c*np.where(c.max(1)[:,None]<.55,1.,.86),0,1)
    if k==1: d=(c[:,0]>c[:,2]*1.6); l=c[d].max(1)[:,None]; c[d]=np.clip(l*np.array([.78,.52,.34])+.02,0,1)
    if k==5: c=c*.0+np.array([.31,.215,.155])
    if k==6: c=c*0+np.array([.09,.06,.05])
    return c
for (p,t,tl,uv,im,k,rm,b) in PTS:
    m=int(N*p.sum()/tot); s=np.sort(rng.choice(len(p),m,p=p/p.sum()))
    r1=np.sqrt(rng.random(m)); r2=rng.random(m); ba=np.stack([1-r1,r1*(1-r2),r1*r2],1)
    q=(uv[tl[s]]*ba[:,:,None]).sum(1)%1; H,W=im.shape[:2]; c=im[(q[:,1]*(H-1)).astype(int),(q[:,0]*(W-1)).astype(int)]
    a=c[:,3]; ok=a>(.6 if k==5 else .35) if k in(2,5,6) else np.ones(m,bool)
    out.append((rm[t[s]][ok]+b,ba[ok],grade(c[:,:3],k)[ok],np.full(ok.sum(),k))); print('PTS',k,ok.sum())
P=[np.concatenate([o[i] for o in out]) for i in range(4)]
perm=rng.permutation(len(P[0])); P=[x[perm] for x in P]
V=np.concatenate(V);NO=np.concatenate(NO);BI=np.concatenate(BI);BW=np.concatenate(BW);K=np.concatenate(K);TR=np.concatenate(TR)
vc=np.concatenate([grade(c[:,:3],PTS[i][5]) for i,c in enumerate(VC)])
S=lambda c:(np.clip(c,0,1)*255).astype(np.uint8)
blobs=[];meta={'verts':len(V),'tris':len(TR),'points':len(P[0]),'bones':[],'keys':[],'views':{}}
def put(name,a):
    b=a.tobytes(); o=sum(len(x) for x in blobs); meta['views'][name]=[o,len(b),str(a.dtype)]; blobs.append(b+b'\0'*(-len(b)%4))
put('position',V.astype(np.float32));put('normal',(np.clip(NO,-1,1)*127).astype(np.int8));put('kind',K.astype(np.uint8));put('bone',BI.astype(np.uint8));WQ=(BW*255).round().astype(int); WQ[:,0]+=255-WQ.sum(1); put('weight',WQ.astype(np.uint8));put('color',S(vc));put('index',TR.astype(np.uint16))
put('pTri',P[0].astype(np.uint16));put('pBary',(P[1][:,:2]*255).round().astype(np.uint8));put('pColor',S(P[2]));put('pKind',P[3].astype(np.uint8))
ki=[];kd=[];off=0
for nme,parts in keys.items():
    i=np.concatenate([a for a,_ in parts]); d=np.concatenate([a for _,a in parts]); ki.append(i);kd.append(d); meta['keys'].append([nme,off,len(i)]); off+=len(i)
kd=np.concatenate(kd); sc=float(np.abs(kd).max()); meta['keyScale']=sc
put('keyIndex',np.concatenate(ki).astype(np.uint16));put('keyDelta',(kd/sc*32767).astype(np.int16))
C=np.array([[1,0,0],[0,0,1],[0,-1,0]])
for b in bones:
    M=np.array(b.matrix_local); hd=yup(M[:3,3]); R=C@M[:3,:3]
    meta['bones'].append({'n':b.name.replace('mixamorig:',''),'p':bi[b.parent.name] if b.parent else -1,'h':hd.round(5).tolist()})
j=json.dumps(meta,separators=(',',':')).encode(); j+=b' '*(-len(j)%4)
open(OUT,'wb').write(b'DKTA'+struct.pack('<I',len(j))+j+b''.join(blobs))
print('DONE',meta['verts'],meta['tris'],meta['points'],len(keys),os.path.getsize(OUT),'bounds',V.min(0),V.max(0))
