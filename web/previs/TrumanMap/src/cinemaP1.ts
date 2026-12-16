import {DepthTexture,HalfFloatType,ShaderMaterial,Vector2,Vector3,Vector4,WebGLRenderTarget,type WebGLRenderer,type Scene,type PerspectiveCamera,type DirectionalLight} from "three";
import {FullScreenQuad} from "three/addons/postprocessing/Pass.js";

// Keep the ordinary editor fast. In cinema mode resolve depth and colour together,
// then estimate short-range obscurance in camera-space metres.
export function cinemaRenderer(renderer:WebGLRenderer,scene:Scene,sun:DirectionalLight){
  const viewport=new Vector4(), focus=new Vector3(), direction=new Vector3();
  const material=new ShaderMaterial({
    depthTest:false,depthWrite:false,
    uniforms:{image:{value:null},depthMap:{value:null},pixel:{value:new Vector2()},nearFar:{value:new Vector2()},radius:{value:1}},
    vertexShader:"varying vec2 uv0; void main(){uv0=uv;gl_Position=vec4(position.xy,0.,1.);}",
    fragmentShader:`
      varying vec2 uv0;
      uniform sampler2D image,depthMap;
      uniform vec2 pixel,nearFar;
      uniform float radius;
      float distanceAt(vec2 p){
        float d=texture2D(depthMap,p).x;
        return nearFar.x*nearFar.y/(nearFar.y-d*(nearFar.y-nearFar.x));
      }
      void main(){
        vec3 c=texture2D(image,uv0).rgb;
        float z=distanceAt(uv0), ao=0.;
        float reach=clamp(radius/max(.01,z),2.,36.);
        for(int i=0;i<8;i++){
          float a=float(i)*2.39996;
          vec2 stepUV=vec2(cos(a),sin(a))*pixel*reach*(.25+.1*float(i));
          float l=z-distanceAt(uv0+stepUV),r=z-distanceAt(uv0-stepUV);
          // Opposing samples reject continuous slopes.
          ao+=smoothstep(.008,.065,l+r)*(1.-smoothstep(.13,.42,max(abs(l),abs(r))));
        }
        gl_FragColor=vec4(c*(1.-.047*ao),1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
  const quad=new FullScreenQuad(material);
  let target:WebGLRenderTarget|undefined;
  let previous=false;
  function setup(camera:PerspectiveCamera,enabled:boolean,extent:number){
    const shadow=sun.shadow;
    if(previous!==enabled){
      previous=enabled;
      const size=Math.min(renderer.capabilities.maxTextureSize,enabled?4096:2048);
      shadow.map?.dispose();shadow.map=null;
      shadow.mapSize.set(size,size);
      shadow.radius=enabled?2:1;
      if(!enabled){target?.dispose();target=undefined}
    }
    camera.getWorldDirection(direction);
    focus.copy(camera.position).addScaledVector(direction,Math.min(45,Math.max(7,Math.abs(camera.position.y)/Math.max(.15,-direction.y))));
    const span=enabled?Math.min(extent,Math.max(18,Math.round(camera.position.y*1.4+16))):extent;
    const grid=span*2/shadow.mapSize.x;
    if(enabled)focus.divideScalar(grid).round().multiplyScalar(grid);else focus.set(0,0,0);
    if(shadow.camera.right!==span||!sun.target.position.equals(focus)){
      sun.position.sub(sun.target.position).add(focus);
      sun.target.position.copy(focus);
      sun.target.updateMatrixWorld();
      Object.assign(shadow.camera,{left:-span,right:span,bottom:-span,top:span});
      shadow.camera.updateProjectionMatrix();
      renderer.shadowMap.needsUpdate=true;
    }
  }
  function draw(view:PerspectiveCamera,enabled:boolean,extent:number){
    if(enabled||previous)setup(view,enabled,extent);
    if(!enabled || !renderer.extensions.has("EXT_color_buffer_float"))return renderer.render(scene,view);
    renderer.getViewport(viewport);
    const w=Math.max(1,Math.round(viewport.z*renderer.getPixelRatio())),h=Math.max(1,Math.round(viewport.w*renderer.getPixelRatio()));
    target??=new WebGLRenderTarget(w,h,{type:HalfFloatType,depthTexture:new DepthTexture(w,h),samples:Math.min(4,renderer.capabilities.maxSamples)});
    target.setSize(w,h);
    const old=renderer.getRenderTarget();
    try{renderer.setRenderTarget(target);renderer.render(scene,view)}
    finally{renderer.setRenderTarget(old)}
    const u=material.uniforms;
    u.image!.value=target.texture;u.depthMap!.value=target.depthTexture;
    u.nearFar!.value.set(view.near,view.far);u.pixel!.value.set(1/w,1/h);
    u.radius!.value=.075*h/Math.tan(view.fov*Math.PI/360);
    quad.render(renderer);
  }
  return {draw,dispose(){target?.dispose();quad.dispose();material.dispose()}};
}
