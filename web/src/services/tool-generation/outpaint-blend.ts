// Estimate the difference between the original and the model's copy just
// inside each edge. Prefix sums let us distinguish a gradual tint from scene
// details without blurring the generated landscape or smearing a single row.
const stride = 6;
function profile(input: ImageData, output: ImageData, left: number, top: number, vertical: boolean, far: boolean) {
    const a = input.data, b = output.data;
    const size = vertical ? input.height : input.width;
    const depth = vertical ? input.width : input.height;
    const width = Math.min(12, depth);
    const sums = new Float64Array((size+1)*stride);
    for (let t = 0; t < size; t++) {
        const k = (t+1)*stride;
        for (let c = 0; c < stride; c++) sums[k+c] = sums[k+c-stride];
        for (let s = 0; s < width; s++) {
            const d = far ? depth-1-s : s;
            const x = vertical ? d : t;
            const y = vertical ? t : d;
            const i = (y*input.width+x)*4;
            const j = ((y+top)*output.width+x+left)*4;
            if (a[i+3]<245 || b[j+3]<245) continue;
            for (let c=0;c<3;c++) sums[k+c] += Math.max(-28,Math.min(28, a[i+c]-b[j+c]));
            if (s>0 && s<width-1) {
                const da = vertical ? 4 : 4*input.width;
                const db = vertical ? 4 : 4*output.width;
                sums[k+3] += Math.min(14, Math.abs(a[i+1]-(a[i+1-da]+a[i+1+da])/2));
                sums[k+4] += Math.min(14, Math.abs(b[j+1]-(b[j+1-db]+b[j+1+db])/2));
            }
            sums[k+5]++;
        }
    }
    return sums;
}

// Apply low frequencies across a broad band, high frequencies only within a
// few pixels. The samples always come from the unmodified overlap.
export function harmonizeMargins(output:ImageData, input:ImageData, left:number, top:number) {
    const w = input.width, h = input.height, a = output.data, b = input.data;
    const W = output.width, H = output.height, right = left+w-1, bottom = top+h-1;
    const profiles = [left,right<W-1,top,bottom<H-1].map((needed,side) =>
        needed ? profile(input, output, left, top, side<2, side%2===1) : null);
    const radius = Math.min(360, Math.max(12, Math.round(Math.min(w,h)*0.26)));
    const current = new Uint8ClampedArray(W*4), previous = new Uint8ClampedArray(W*4);
    for(let y=0;y<H;y++){
        previous.set(current);
        current.set(a.subarray(y*W*4,(y+1)*W*4));
        const v = Math.max(top,Math.min(bottom,y));
        for(let x=0;x<W;x++){
            if(x>=left && x<=right && y>=top && y<=bottom) { x=right; continue; }
            const u = Math.max(left,Math.min(right,x));
            const dx = Math.abs(x-u), dy = Math.abs(y-v);
            const distance = Math.sqrt(dx*dx+dy*dy);
            const side = dx>=dy ? (x<left?0:1) : (y<top?2:3);
            const sums=profiles[side];
            if (!sums) continue;
            const p = side<2 ? v-top : u-left;
            const scale = Math.min(128, Math.ceil(distance*0.42)+3);
            const start = Math.max(0,p-scale)*stride;
            const end = Math.min(side<2?h:w,p+scale+1)*stride;
            const count = sums[end+5]-sums[start+5];
            if(!count) continue;
            const i=(y*W+x)*4, j=((v-top)*w+u-left)*4, k=(v*W+u)*4;
            const t=Math.min(1,distance/radius);
            const broad=1-t*t*(3-2*t);
            const detail = b[j+3] > 244 ? Math.max(0,1-distance/7)**2 : 0;
            const sourceTexture=(sums[end+3]-sums[start+3])/count;
            const modelTexture=(sums[end+4]-sums[start+4])/count;
            const extra=Math.max(0,sourceTexture-modelTexture);
            const gain=Math.min(0.85,extra/Math.max(1,modelTexture))*(0.55+0.45*broad);
            // Match fine photographic grain only where measured in the source.
            // A fixed spatial sequence is stable across reopens and retries.
            const noise= Math.sin(x*12.9898+y*78.233)*43758.5453;
            const grain = (noise-Math.floor(noise)-0.5)*Math.min(4.5,extra*3.2)*(0.75+0.25*broad);
            const jx=x*4;
            const fine = gain && x>0 && y>0 && x<W-1 && y<H-1
                ? current[jx+1]-(current[jx-3]+current[jx+5]+previous[jx+1]+a[i+4*W+1])/4 : 0;
            const boost=grain+gain*Math.min(14,Math.max(-14,fine));
            for(let c=0;c<3;c++){
                const diff=(sums[end+c]-sums[start+c])/count;
                const edge=Math.max(-25,Math.min(25,b[j+c]-a[k+c]));
                a[i+c] += diff*broad*(1-detail)+edge*detail+boost;
            }
        }
    }
}
