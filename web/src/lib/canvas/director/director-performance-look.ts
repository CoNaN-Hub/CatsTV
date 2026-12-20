import { Color, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, Object3D, SkinnedMesh, SphereGeometry } from "three";
import { disposeDirectorObject3D } from "./director-resources";
import type { PerformanceSample } from "./director-performance";

const clamp = (n: number) => Math.max(0, Math.min(1, n));
const falloff = (n: number) => Math.exp(-n * n);
const morphs = ["jaw", "smile", "blink", "gazeX", "gazeY", "brow", "browTilt"] as const;

// Landmarks in the bundled CC0 actors' bind space. These meshes contain
// separate lips, eye sockets, eyeballs and brows, but no facial blend shapes.
function styleMesh(mesh: SkinnedMesh, female: boolean, shirt: string) {
    const geometry = mesh.geometry.clone();
    const p = geometry.getAttribute("position");
    const colors = new Float32BufferAttribute(new Float32Array(p.count * 3), 3);
    const offsets = Object.fromEntries(morphs.map(key => [key, new Float32BufferAttribute(new Float32Array(p.count * 3), 3)]));
    const skin = new Color(female ? "#efbb99" : "#dca481");
    const lips = new Color(female ? "#ae534b" : "#b6715d");
    const lash = new Color("#392020");
    const sclera = new Color("#fff4e3");
    const iris = new Color("#271816");
    const mouthY = female ? 1.58445 : 1.622;
    const eyeY = female ? 1.656 : 1.6986;
    const eyeX = female ? 0.0345 : 0.0338;
    const eyeZ = female ? 0.0591 : 0.0659;
    const body = mesh.name.startsWith("Super");
    const color = new Color();
    for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const ax = Math.abs(x), dx = ax - eyeX, dy = y - eyeY;
        color.copy(skin);
        if (mesh.name === "Eyes") {
            // Move the iris over the spherical surface; pull both globes
            // behind the closing lids instead of painting a line over them.
            const pupil = z > eyeZ ? clamp((0.008 - Math.hypot(dx, dy)) * 900) : 0;
            color.copy(sclera).lerp(iris, pupil);
            if (pupil > 0.9 && Math.hypot(x - Math.sign(x) * eyeX + 0.002, dy - 0.002) < 0.0012) color.copy(sclera);
            p.setZ(i, z + 0.002);
            offsets.gazeX.setXYZ(i, z - eyeZ, 0, -dx * Math.sign(x));
            offsets.gazeY.setXYZ(i, 0, z - eyeZ, -dy);
            offsets.blink.setXYZ(i, 0, -dy * 0.71, -0.012);
        } else if (mesh.name === "Eyebrows") {
            color.copy(lash);
            p.setZ(i, z + 0.001);
            p.setY(i, y - dx * (female ? 0.1 : 0.135));
            offsets.brow.setXYZ(i, 0, 0.013, -0.001);
            offsets.browTilt.setXYZ(i, 0, -dx * 0.23, 0.001);
        } else if (z > 0.025 && y > mouthY - 0.058 && ax < 0.075) {
            const height = y - mouthY;
            const front = clamp((z - 0.03) * 22);
            // The two lip loops meet in the rest mesh. Their opposing normals
            // distinguish upper and lower edges, even at the same height.
            const rim = Math.abs(height) < 0.0025 && ax < 0.021 && z > 0.072;
            const lower = rim ? Number(geometry.getAttribute("normal").getY(i) > 0) : clamp((0.001 - height) / 0.003);
            const jaw = lower * clamp((height + 0.057) / 0.023) * front * falloff(x / 0.046)
                * (1 - 0.62 * clamp((ax - 0.009) / 0.013) * falloff(height / 0.01));
            const lip = front * falloff(height / 0.012) * falloff(x / 0.025);
            p.setZ(i, z - lip * 0.005);
            p.setY(i, y + lip * (0.0012 + (female ? 0.0007 : 0.0016) * falloff(x / 0.005) - height * 0.23));
            const corner = front * falloff(height / 0.016) * falloff((ax - 0.026) / 0.014);
            offsets.jaw.setXYZ(i, 0, -0.013 * jaw, -0.003 * jaw);
            offsets.smile.setXYZ(i, 0.005 * Math.sign(x) * corner, 0.009 * corner, -0.002 * corner);
            const pink = clamp((0.028 - ax) * 220) * clamp((0.007 - Math.abs(height)) * 400);
            color.lerp(lips, pink);
            if (Math.abs(height) < 0.01 && ax < 0.03 && geometry.getAttribute("uv").getY(i) > 0.58) color.copy(lash);
            const lid = clamp((0.025 - Math.abs(dx)) * 150) * clamp((0.02 - Math.abs(dy)) * 110);
            offsets.blink.setXYZ(i, 0, -dy * lid, 0.0015 * lid);
            if (Math.abs(dy - 0.005) < 0.002 && Math.abs(dx) < 0.014 && z > 0.07) color.lerp(lash, 0.75);
        }
        if (body && y < 1.475 && y > 0.92 && ax < 0.21) {
            // Bridge the ribcage and waist with a looser garment silhouette.
            const fabric = clamp((0.21 - ax) * 16) * clamp((y - 0.92) * 8) * clamp((1.475 - y) * 12);
            const front = clamp(z * 14) * fabric;
            const depth = (female ? 0.146 : 0.14) - 0.041 * clamp((1.29 - y) * 4) - 0.039 * (x / 0.133) ** 2;
            p.setZ(i, z + Math.max(0, depth - z) * front);
            p.setX(i, x * (1 + 0.13 * fabric * falloff((y - 1.16) / 0.16)));
        }
        colors.setXYZ(i, color.r, color.g, color.b);
    }
    geometry.setAttribute("color", colors);
    geometry.morphTargetsRelative = true;
    geometry.morphAttributes.position = morphs.map(key => offsets[key]);
    if (body) geometry.computeVertexNormals();
    const material = new MeshStandardMaterial({ roughness: mesh.name === "Eyes" ? 0.29 : 0.81, vertexColors: true });
    if (body) applyKnitMaterial(material, female, shirt);
    return { geometry, material };
}

// Cut the neckline, ribbed cuffs and waistband in rest coordinates so the
// clothing stays registered to the same skinned vertices through gestures.
function applyKnitMaterial(material: MeshStandardMaterial, female: boolean, shirt: string) {
    material.onBeforeCompile = shader => {
        shader.uniforms.shirt = { value: new Color(shirt).multiplyScalar(female ? 0.64 : 0.8) };
        shader.uniforms.fit = { value: female ? [1.507, 0.624] : [1.557, 0.683] };
        shader.vertexShader = "varying vec3 rest;\n" + shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nrest = position;");
        shader.fragmentShader = "varying vec3 rest; uniform vec3 shirt; uniform vec2 fit;\n" +
            shader.fragmentShader.replace("#include <color_fragment>", `#include <color_fragment>
            float edge = min(fit.x - rest.y - 0.42 * rest.z, fit.y - abs(rest.x));
            if (rest.y < 1.026) {
                diffuseColor.rgb = rest.y < 0.118 ? vec3(0.042,0.022,0.015) : vec3(0.033,0.045,0.058);
            } else if (edge > 0.) {
                float trim = min(edge, rest.y - 1.026);
                float knit = trim < 0.032 ? 0.76 + 0.035 * cos(550. * (rest.x + rest.z)) : 1.;
                diffuseColor.rgb = shirt * knit;
            }`);
    };
}

function hairAndAccessories(female: boolean) {
    const group = new Group();
    const hair = new MeshStandardMaterial({ color: female ? "#492922" : "#282122", roughness: 0.67 });
    const gold = new MeshStandardMaterial({ color: "#eaba70", metalness: 0.46 });
    const sphere = new SphereGeometry(1, 28, 18);
    const lock = (x: number, y: number, z: number, a: number, b: number, c: number, roll: number, material = hair) => {
        const mesh = new Mesh(sphere, material);
        mesh.userData.directorActor = true;
        mesh.position.set(x, y, z);
        mesh.rotation.z = roll;
        mesh.scale.set(a, b, c);
        group.add(mesh);
    };
    const crown = female ? 1.72 : 1.759;
    lock(0, crown, -0.019, 0.088, 0.062, 0.107, 0);
    lock(0, crown - 0.058, -0.061, 0.076, 0.094, 0.064, 0);
    lock(0.021, crown + 0.013, 0.042, 0.069, 0.036, 0.055, -0.31);
    lock(-0.044, crown + 0.008, 0.029, 0.042, 0.031, 0.063, 0.53);
    for (const sign of [-1, 1]) {
        lock(sign * 0.071, crown - 0.023, -0.014, 0.014, 0.046, 0.061, sign * 0.18);
        lock(sign * 0.067, crown - 0.034, 0.04, 0.011, 0.032, 0.018, sign * 0.04);
        if (female) lock(sign * 0.079, 1.614, -0.002, 0.006, 0.011, 0.006, 0, gold);
    }
    if (female) {
        lock(0, 1.712, -0.144, 0.072, 0.069, 0.064, 0.12);
        lock(0, 1.708, -0.122, 0.069, 0.061, 0.023, 0, gold);
    } else gold.dispose();
    return group;
}

export function bindDirectorPerformanceLook(model: Object3D, female: boolean, shirt: string) {
    const head = model.getObjectByName("Head");
    const meshes: SkinnedMesh[] = [];
    model.traverse(node => { if (node instanceof SkinnedMesh && /^(Super|Eyes|Eyebrows)/.test(node.name)) meshes.push(node); });
    const skeleton = meshes[0]?.skeleton;
    const index = head && skeleton ? skeleton.bones.findIndex(bone => bone === head) : -1;
    if (!head || index < 0 || meshes.length !== 3) return null;
    const hair = hairAndAccessories(female);
    hair.applyMatrix4(skeleton.boneInverses[index]);
    head.add(hair);
    const originals = meshes.map(mesh => {
        const original = { geometry: mesh.geometry, material: mesh.material, weights: mesh.morphTargetInfluences, names: mesh.morphTargetDictionary };
        const styled = styleMesh(mesh, female, shirt);
        mesh.geometry = styled.geometry;
        mesh.material = styled.material;
        mesh.updateMorphTargets();
        return () => {
            mesh.geometry = original.geometry;
            mesh.material = original.material;
            mesh.morphTargetInfluences = original.weights;
            mesh.morphTargetDictionary = original.names;
            styled.geometry.dispose();
            styled.material.dispose();
        };
    });
    return {
        sample(pose: PerformanceSample) {
            for (const mesh of meshes) {
                morphs.forEach((channel, i) => {
                    mesh.morphTargetInfluences![i] = channel === "blink" ? 1 - pose.eyeOpen : pose[channel];
                });
            }
        },
        dispose() {
            head.remove(hair);
            disposeDirectorObject3D(hair);
            originals.forEach(restore => restore());
        },
    };
}
