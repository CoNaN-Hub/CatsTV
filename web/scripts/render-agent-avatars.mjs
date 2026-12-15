// Run from web with bun scripts/render-agent-avatars.mjs. Each strip contains
// eight 64px poses, in the order used by canvas-agent-avatar.css.
import { chromium } from "playwright";
import { existsSync, writeFileSync } from "node:fs";

const coats = {
    // Top left, forehead, top right, left cheek, chin, right cheek, ear, iris
    super:      ["ffcfaa","faf098","d5f190","ffafd7","d1bafa","98caff","ff89ae","593961"],
    writer:     ["b2d4ff","abcafa","88baff","8dacf9","839ce5","69a1f1","f899bc","324473"],
    director:   ["ffc29c","ffa893","ff947e","ff8497","ee647e","fd756c","e25368","642a46"],
    visual:     ["e1fa9b","c5f591","a6eaa4","a2e88c","72cf91","6ad7ad","f48ba6","285542"],
    editor:     ["ffdf8f","ffda7c","ffbf65","ffba77","ff974d","ffad4a","ff8066","6a3841"],
    sound:      ["a0ffec","82edec","70d9f1","61e6d8","57cada","48bfe6","ff99b6","26516c"],
    reviewer:   ["e4c5ff","d7b7ff","c0a5ff","d69df9","b78af4","9a87eb","f784bf","49306a"],
    layout:     ["ffd7e9","ffc4e8","ffafd9","fc98c9","ed87c7","ee91e7","ec6096","6a365e"],
    generalist: ["f4f4f7","e5e8ef","dae2f1","d4d6e3","adb6cf","b7c7dd","f599aa","414765"],
};

// Hand-drawn pixel shapes on a 64-unit grid. All poses share the same head;
// the eye direction, eyelids, mouth and crown are drawn independently.
function drawStrip({ coat, size, crowned }) {
    const canvas = document.createElement("canvas");
    canvas.width = size * 8;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    ctx.scale(size / 64, size / 64);
    const [left, top, right, pink, chin, blue, ear, iris] = coat.map(hex => "#" + hex);
    function gradient(x, y, x2, y2, colors) {
        const g = ctx.createLinearGradient(x, y, x2, y2);
        colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
        return g;
    }
    function rect(color, x, y, w, h) {
        ctx.fillStyle = color;
        ctx.fillRect(x, y, w, h);
    }
    function path(color, d) {
        ctx.fillStyle = color;
        ctx.fill(new Path2D(d));
    }
    const head = new Path2D("M2 38H4V32H6V21H8V17H10V14H12V10H16V14H20V17H23V21H41V17H44V14H48V10H52V14H54V17H56V21H58V32H60V38H62V49H60V53H56V56H52V58H46V60H18V58H12V56H8V53H4V49H2Z");
    const white = "#fffafd";
    for (let pose = 0; pose < 8; pose++) {
        ctx.save();
        ctx.clip(head);
        rect(gradient(6, 26, 58, 17, [left,top,right]), 2, 10, 60, 50);
        path(gradient(5, 34, 58, 54, [pink,chin,blue]), "M2 36H9V40H22V43H40V36H56V38H62V60H2Z");
        path(gradient(10, 35, 51, 49, [left, pink, chin]), "M9 35H43V50H39V53H25V51H16V47H12V40H9Z");
        path("#ffffff61", "M14 29V26H19V24H25V21H28V26H23V29Z");
        path("#634b9424", "M2 48H5V52H9V55H16V54H24V56H40V54H48V55H55V52H59V48H62V60H2Z");
        path(ear, "M12 16H16V19H19V23H15V26H10V22H12ZM52 16H48V19H45V23H49V26H54V22H52Z");
        for (const x of [12, 34]) {
            ctx.save();
            ctx.translate(x, 30);
            if (pose === 1) {
                rect(iris, 2, 9, 14, 2);
            } else if (pose === 4) {
                path(iris, "M2 11V7H5V5H7V3H11V5H13V7H16V11H13V9H11V7H7V9H5V11Z");
            } else {
                path(white, "M0 3H4V0H16V3H18V14H16V16H2V14H0Z");
                const dx = pose === 2 ? 2 : pose === 0 || pose === 5 ? 10 : 6;
                rect(iris, dx, pose === 3 ? 7 : 4, 6, 7);
                if (pose === 7) rect(blue, 12, 15, 3, 4);
            }
            ctx.restore();
        }
        rect(iris, 30, 45, 4, 2);
        path(iris, pose === 7 ? "M28 52V50H30V49H34V50H36V52H34V51H30V52Z"
            : "M26 48H28V50H31V48H33V50H36V48H38V51H36V52H33V51H31V52H28V51H26Z");
        ctx.restore();

        if (crowned) {
            ctx.save();
            if (pose === 5 || pose === 6 || pose === 4) ctx.translate(0, -2);
            rect("#fa960e", 23, 12, 18, 4);
            path("#ffbf0d", "M20 4H24V7H29V4H35V7H40V4H44V12H20Z");
            rect("#ff5c73", 29, 7, 6, 3);
            ctx.restore();
        }
        ctx.translate(64, 0);
    }
    return canvas.toDataURL();
}

const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(p => p && existsSync(p));
const browser = await chromium.launch({ executablePath });
try {
    const page = await browser.newPage();
    for (const [name, coat] of Object.entries(coats)) {
        const png = await page.evaluate(drawStrip, { coat, size: 64, crowned: name === "super" });
        writeFileSync(new URL("../src/assets/agent-avatars/" + name + ".png", import.meta.url), Buffer.from(png.split(",")[1], "base64"));
    }
} finally {
    await browser.close();
}
