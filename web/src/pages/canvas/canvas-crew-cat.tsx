import { Check, CircleAlert, CirclePause, Clock3 } from "lucide-react";
import superFace from "@/assets/agent-crew/super.webp";
import superBlink from "@/assets/agent-crew/super-blink.webp";
import superLook from "@/assets/agent-crew/super-look.webp";
import writer from "@/assets/agent-crew/writer.webp";
import writerBlink from "@/assets/agent-crew/writer-blink.webp";
import visual from "@/assets/agent-crew/visual.webp";
import visualBlink from "@/assets/agent-crew/visual-blink.webp";
import sound from "@/assets/agent-crew/sound.webp";
import soundBlink from "@/assets/agent-crew/sound-blink.webp";
import director from "@/assets/agent-crew/director.webp";
import directorBlink from "@/assets/agent-crew/director-blink.webp";
import { activeCrewJob, crewNames, type CrewJob, type CrewState } from "./canvas-crew-jobs";
import "./canvas-crew.css";

const faces = {
    super: [superFace, superBlink], writer: [writer, writerBlink],
    visual: [visual, visualBlink], sound: [sound, soundBlink], director: [director, directorBlink],
};

export function CrewCat({ job }: { job: CrewJob }) {
    const [face, blink] = faces[job.role];
    const active = activeCrewJob(job);
    return <span className="canvas-crew-cat" aria-hidden="true" data-role={job.role} data-state={job.state}>
        <img src={job.role === "super" && job.state === "waiting" ? superLook : face} alt="" draggable={false}/>
        {active && <img src={blink} alt="" draggable={false}/>}
    </span>;
}

function CrewStatus({ state }: { state: CrewState }) {
    if (state === "working" || state === "waiting") return <span className="canvas-crew-pulse" aria-hidden="true"><i/><i/><i/></span>;
    const Icon = state === "done" ? Check : state === "issue" ? CircleAlert :
        state === "confirm" || state === "stopped" ? CirclePause : Clock3;
    return <Icon size={14} aria-hidden="true"/>;
}

export function CrewRows({ rows }: { rows: CrewJob[] }) {
    return <div className="canvas-crew-rows" role="list" aria-label="协作进度">
        {rows.map(job => <div key={job.role} className="canvas-crew-row" role="listitem"
            data-crew-source={job.role} data-state={job.state}>
            <CrewCat job={job}/>
            <span className="canvas-crew-name">{crewNames[job.role]}</span>
            <span className="canvas-crew-label" title={job.label}>{job.label}</span>
            <CrewStatus state={job.state}/>
        </div>)}
    </div>;
}
