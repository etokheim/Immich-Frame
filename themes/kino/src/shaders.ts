/**
 * Kino transition shaders: bodies for GLStage.transition (GLSL ES 1.0). uv has a top-left origin;
 * fromColor/toColor sample the two composed frames; u_noise is the engine's tileable fBm.
 */

/**
 * Lyslekkasje (light leak / film burn) — only at chapter boundaries. An organic diagonal front swaps the
 * frames while warm light rides it. Review fix: the light must not burn out faces, so it is
 *  - kept to the edges of the frame (the centre, where faces usually are, gets a quarter at most),
 *  - capped (peak 0.55) and applied as a screen blend that fades out over bright pixels (skin highlights),
 *  - soft-shouldered, so nothing clips to white.
 */
export const LEAK = `
vec3 transition(vec2 uv){
  float p=u_t, asp=u_res.x/u_res.y; vec2 q=vec2(uv.x*asp,uv.y);
  float n=texture2D(u_noise,q*0.35+vec2(p*0.08,u_seed)).r;
  float n2=texture2D(u_noise,q*0.9+vec2(u_seed,p*0.2)).g;
  float s=uv.x*0.72+uv.y*0.28+0.22*(uv.y-0.5)*(uv.y-0.5)+(n-0.5)*0.38;
  float d=s-mix(-0.35,1.35,p);
  float m=1.0-smoothstep(-0.16,0.16,d);
  vec3 c=mix(fromColor(uv),toColor(uv),m);
  float bell=pow(sin(p*3.14159),1.4);
  vec2 src=vec2(mix(-0.15,1.15,p),-0.14); vec2 e=(uv-src)*vec2(asp*0.55,1.0);
  float L=(exp(-d*d*30.0)*(0.35+0.65*n2)+exp(-d*d*5.0)*0.14+exp(-dot(e,e)*7.0)*0.6)*bell;
  vec2 cq=(uv-0.5)*vec2(1.0,0.85);
  float edge=smoothstep(0.10,0.46,length(cq));
  L*=mix(0.25,1.0,edge);
  L=min(L,0.55);
  vec3 ramp=mix(vec3(0.72,0.14,0.05),vec3(1.0,0.48,0.15),smoothstep(0.0,0.3,L));
  ramp=mix(ramp,vec3(1.0,0.78,0.52),smoothstep(0.3,0.55,L));
  float lum=dot(c,vec3(0.299,0.587,0.114));
  vec3 lit=1.0-(1.0-c)*(1.0-ramp*L);
  c=mix(c,lit,1.0-0.7*smoothstep(0.4,0.85,lum));
  vec3 over=max(c-0.86,0.0);
  return min(c,0.86)+over/(1.0+over*3.0);
}`;

/**
 * Flytande (liquid film dissolve): a low-frequency noise field melts frame A into B; the moving boundary
 * refracts both frames slightly, with a faint warm sheen on the melt edge.
 */
export const LIQUID = `
float fld(vec2 uv,float asp){ vec2 q=vec2(uv.x*asp,uv.y);
  return texture2D(u_noise,q*0.16+vec2(0.31,0.17)+u_seed).g*0.75+texture2D(u_noise,q*0.34+vec2(0.6,0.2)).r*0.25; }
vec3 transition(vec2 uv){
  float p=u_t, asp=u_res.x/u_res.y, ep=0.03, bell=sin(p*3.14159);
  vec2 dr=vec2(p*0.06,-p*0.04);
  float f=fld(uv+dr,asp);
  vec2 gr=vec2(fld(uv+dr+vec2(ep,0.0),asp)-f, fld(uv+dr+vec2(0.0,ep),asp)-f)/ep;
  vec2 off=gr*0.012*bell;
  float mv=f*0.6+uv.x*0.4, t=mix(-0.32,1.32,p);
  float m=1.0-smoothstep(t-0.16,t+0.16,mv);
  vec3 a=fromColor(uv+off);
  vec3 b=toColor(uv-off*0.8);
  vec3 c=mix(a,b,m);
  float edge=clamp(1.0-abs(mv-t)/0.16,0.0,1.0);
  float sheen=clamp(dot(normalize(gr+vec2(1e-4)),vec2(-0.6,-0.8)),0.0,1.0);
  return c+vec3(1.0,0.93,0.84)*edge*edge*sheen*0.10*bell;
}`;

/**
 * Zoom gjennom (zoom-through): dives into frame A's main photo with a few jittered radial taps, crosses
 * at the midpoint in a soft dip, and settles out of frame B's main photo. u_p0 = (A centre, B centre).
 */
export const ZOOM = `
vec3 transition(vec2 uv){
  float p=u_t;
  float k1=smoothstep(0.0,0.5,p), k2=1.0-smoothstep(0.5,1.0,p);
  float m=smoothstep(0.4,0.6,p);
  float j=hash12(gl_FragCoord.xy);
  vec3 col=vec3(0.0);
  if(m<0.999){ vec2 c=u_p0.xy; vec2 d=uv-c; vec3 acc=vec3(0.0); float za=1.0+k1*k1*0.85;
    for(int i=0;i<6;i++){ float f=(float(i)+j)/6.0; acc+=fromColor(c+d/(za*(1.0+k1*0.11*f))); } col+=acc/6.0*(1.0-m); }
  if(m>0.001){ vec2 c=u_p0.zw; vec2 d=uv-c; vec3 acc=vec3(0.0); float zb=1.0+k2*k2*0.85;
    for(int i=0;i<6;i++){ float f=(float(i)+j)/6.0; acc+=toColor(c+d/(zb*(1.0+k2*0.11*f))); } col+=acc/6.0*m; }
  return col*(1.0-0.35*exp(-pow((p-0.5)*6.0,2.0)));
}`;

/** Krossfade: the cheap fallback (slow devices, motion "redusert"). */
export const CROSSFADE = `
vec3 transition(vec2 uv){ float k=u_t*u_t*(3.0-2.0*u_t); return mix(fromColor(uv),toColor(uv),k); }`;
