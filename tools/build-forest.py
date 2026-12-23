"""Regenerate seven foreground tree variants with Blender in background mode.
Pass -- followed by an output directory to save the editable scene as well.
"""
import bpy, math, random, sys
from mathutils import Vector
from math import sin, cos, pi, tau
from pathlib import Path
from collections import defaultdict

if not bpy.app.background:
    raise RuntimeError('Run in a separate Blender background process')

public = Path(__file__).resolve().parents[1] / "public"
assets = public / "models"
assets.mkdir(exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = 'METRIC'
rng = random.Random(610)
materials = {}
bark = bpy.data.materials.new('Bark')
bark.use_nodes = True
bark.diffuse_color = (.42, .29, .19, 1)
bark.node_tree.nodes.get('Principled BSDF').inputs['Roughness'].default_value = .91
materials['Bark'] = bark

# Blender Z up. Architecture is authored in a local tangent/radial frame.
def polar(a, r, u, h):
    return Vector((r*cos(a)-u*sin(a), r*sin(a)+u*cos(a), h))

class Mesh:
    def __init__(self):
        self.vertices, self.faces, self.uv = [], [], []
    def quad(self,a,b,c,d,uv=None):
        start = len(self.vertices)
        self.vertices.extend((a,b,c,d))
        self.faces.append(tuple(range(start,start+4)))
        if uv is None:
            w, h = (b-a).length/2, (d-a).length/2
            uv = ((0,0),(w,0),(w,h),(0,h))
        self.uv.extend(uv)
    def finish(self, name, material):
        geo = bpy.data.meshes.new(name)
        geo.from_pydata(self.vertices, [], self.faces)
        geo.update()
        layer = geo.uv_layers.new()
        layer.data.foreach_set("uv", [x for pair in self.uv for x in pair])
        obj = bpy.data.objects.new(name, geo)
        scene.collection.objects.link(obj)
        obj.data.materials.append(materials[material])
        return obj

def pipe(mat, points, radii, edges=6, grain=1):
    span = 0
    prev = None
    axis = Vector((1,0,0))
    for i,center in enumerate(points):
        tangent = (points[min(i+1,len(points)-1)]-points[max(0,i-1)]).normalized()
        if abs(tangent.dot(axis)) > .99:
            axis = Vector((0,1,0))
        v = tangent.cross(axis).normalized()
        axis = v.cross(tangent).normalized()
        ring = [center + (axis*cos(k*math.tau/edges)+v*sin(k*math.tau/edges))*radii[i]
                for k in range(edges)]
        if prev:
            end = span+(center-points[i-1]).length/grain
            for k in range(edges):
                j = (k+1)%edges
                parts[mat].quad(prev[k],prev[j],ring[j],ring[k],
                    ((k/edges,span),((k+1)/edges,span),((k+1)/edges,end),(k/edges,end)))
            span = end
        prev = ring

def export(name, objects):
    bpy.ops.object.select_all(action='DESELECT')
    for obj in objects:
        obj.select_set(True)
    bpy.ops.export_scene.gltf(filepath=str(assets/(name+'.glb')),use_selection=True,
        export_format='GLB',export_yup=True,export_materials='EXPORT',export_extras=False)

V=Vector
R=rng.uniform
materials['Foliage']=bpy.data.materials.new('Foliage')
leafmat=materials['Foliage']
leafmat.use_nodes=True
nodes=leafmat.node_tree.nodes
bs=nodes.get('Principled BSDF')
bs.inputs['Roughness'].default_value=.8
color=nodes.new('ShaderNodeVertexColor')
color.layer_name='Tint'
leafmat.node_tree.links.new(color.outputs[0],bs.inputs['Base Color'])
alltrees=[]
pal={'willow':(.165,.277,.052),'broadleaf':(.088,.224,.038),'peach':(.146,.243,.055),'pine':(.043,.146,.063)}
def foliage(a,b,c,d,shade):
    # Broad leaves use a complete scanned cluster on each twig.
    uv = ((0,0),(1,0),(1,1),(0,1)) if species in ('broadleaf','peach') else None
    parts['Foliage'].quad(a,b,c,d,uv)
    tint=tuple(min(1,k*shade) for k in pal[species])
    colors.extend([(*[k*val for k in tint],1) for val in (.61,.92,1.16,.91)])
def spray(p,a,length,w,dz,shade):
    direction=polar(a,length,0,dz)
    side=polar(a+pi/2,w,0,R(-w,w)*.75)
    mid=p+direction*.42
    if species in ('broadleaf','peach'):
        # Narrow petiole and a broader, twisted tip.
        end=p+direction
        side*=1.15
        foliage(p-side*.42,p+side*.42,end+side,end-side,shade)
    else:
        foliage(p,mid-side,p+direction,mid+side,shade)
def branch(points,r):
    pipe('Bark',points,r,5,1.8)
for species in pal:
  for v in range(1 if species=='peach' else 2):
    name=species+str(v)
    parts=defaultdict(Mesh)
    colors=[]
    willow=species=='willow'
    pine=species=='pine'
    peach=species=='peach'
    H={'willow':9,'pine':11,'peach':4.6,'broadleaf':9}[species]
    r={'willow':2.55,'pine':2.4,'peach':2.15,'broadleaf':3.4}[species]*(1+.12*v)
    lean=R(-1.0,1.0) if willow else R(-.38,.38)
    def core(t):
        return V((lean*t+.215*sin(9*t+v)*t,.32*sin(6*t)*t,t*H))
    ts=[-.075,.008,.064,.2,.33,.46,.59,.7,.82,.94]
    pipe('Bark',[core(t) for t in ts],[H*f for f in (.074,.058,.046,.037,.031,.026,.021,.016,.011,.002)],10,1.65)
    for i in range(7):
        a=tau*i/7
        branch([core(.06),polar(a,.05*H,0,.1),polar(a,H*.13,.17,-.18)],[H*.022,H*.018,.02])
    for j in range(20 if pine else 16):
        a=j*2.4+v+R(-.56,.56)
        frac=j/(20 if pine else 16)
        base=.235+frac*.565+R(-.085,.085)
        reach=r*(1-frac**2*.78)*R(.69,1.25)
        tip=polar(a,reach,.1,H*(base+.04 if pine else .63+.29*frac)+R(-.28,.3))
        elbow=core(base).lerp(tip,.5)+polar(a,.23,.24,-.23)
        mid=core(base).lerp(elbow,.56)+polar(a,.08,.11,-.14)
        bend=elbow.lerp(tip,.47)+polar(a,.055,-.052,-.04)
        branch([core(base),mid,elbow,bend,tip],[H*(.016-.009*frac),H*.011,H*.008,H*.004,.016])
        for k in range(4):
            angle=a+(k-1.5)*.64
            p=tip.lerp(bend,R(.05,.99))
            end=p+polar(angle,r*R(.21,.49),0,R(.08,.42) if pine else H*R(.032,.125))
            branch([p,end],[.042,.013])
            shade=R(.62,1.18)*(.76+.35*frac)
            if willow:
                # Fan out lateral twigs around each drooping shoot.
                for fork in range(4):
                    f=angle+fork*1.68
                    bud=end+polar(f,R(.24,.73),0,R(-.24,.55))
                    branch([end,bud],[.014,.004])
                    for k2 in range(13):
                        spray(bud,f+k2*2.4,R(.15,.39),R(.04,.095),R(-.33,.20),shade*R(.85,1.36))
                for strand in range(5):
                    az=angle+R(-.56,.56)
                    reach2=R(.28,1.08)
                    drop=min(end.z-.4,R(1.25,6.4)*(1-.22*frac))
                    def at(t):
                        return end+polar(az,reach2*(1-(1-t)**4),.075*sin(t*6),.19*sin(t*pi)-drop*t**1.4)
                    pts=[at(i/6) for i in range(7)]
                    for i in range(6):
                        offset=polar(az+pi/2,.012-i*.0016,0,0)
                        foliage(pts[i]-offset,pts[i]+offset,pts[i+1]+offset,pts[i+1]-offset,shade*.58)
                    for i in range(18):
                        t=(i+rng.random())/18
                        spray(at(t),az+i*2.4,R(.086,.215),R(.024,.048),R(-.25,-.11),shade*R(.7,1.25))
                for i in range(20):
                    spray(end,angle+i*2.4,R(.11,.4),.065,R(-.23,.32),shade)
            else:
                for q in range(6):
                    ang=angle+q*2.4
                    center=end+polar(ang,R(.04,.49),0,R(-.14,.17) if pine else R(-.4,.44))
                    branch([end,center],[.016,.006])
                    for i in range(8):
                        size=.49 if peach else .88
                        spray(center,ang+i*2.4,size*R(.23,.76),size*R(.11,.23),R(.04,.29) if pine else size*R(-.33,.5),shade*R(.62,1.29))
    trunk=parts['Bark'].finish(name+'Stem','Bark')
    leaves=parts['Foliage'].finish(name+'Crown','Foliage')
    attr=leaves.data.color_attributes.new(name='Tint',type='BYTE_COLOR',domain='POINT')
    attr.data.foreach_set('color',[x for col in colors for x in col])
    leaves.data.color_attributes.active_color=attr
    alltrees.extend([trunk,leaves])
export('forest', alltrees)
if '--' not in sys.argv:
    sys.exit(0)
out = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
out.mkdir(parents=True, exist_ok=True)
for i,obj in enumerate(alltrees):
    obj.location.x=(i//2-3)*9
mat=materials['Bark']
tree=mat.node_tree
bs=tree.nodes.get('Principled BSDF')
for i,ch in enumerate(('Diffuse','Rough','nor_gl')):
    n=tree.nodes.new('ShaderNodeTexImage')
    n.image=bpy.data.images.load(str(public/'textures/pbr'/('bark_willow-'+ch+'.jpg')))
    if i: n.image.colorspace_settings.name='Non-Color'
    n.location=(-900,400-340*i)
    pin=n.outputs[0]
    if i==2:
        nm=tree.nodes.new('ShaderNodeNormalMap')
        nm.location=(-510,-220)
        tree.links.new(pin,nm.inputs['Color'])
        pin=nm.outputs[0]
    tree.links.new(pin,bs.inputs[['Base Color','Roughness','Normal'][i]])
for area in bpy.context.screen.areas:
    if area.type=='VIEW_3D':
        v=area.spaces.active.region_3d
        v.view_rotation=V((0,1,-.18)).to_track_quat('-Z','Y')
        v.view_distance=44
        v.view_location=(0,0,5)
        area.spaces.active.shading.color_type='VERTEX'
bpy.ops.file.pack_all()
bpy.context.preferences.filepaths.save_version=0
bpy.ops.wm.save_as_mainfile(filepath=str(out/'WestLake-Forest-local.blend'),compress=True)
