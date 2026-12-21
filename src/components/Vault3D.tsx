import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { AgentInfo } from "../lib/types";
import { groupOf } from "../lib/agents";

export type AgentState = "working" | "standby" | "sleeping" | "waiting" | "failed" | "recovering";

const STATE_COLORS: Record<AgentState, number> = {
  working: 0xff8a2e,
  standby: 0x12b5a5,
  sleeping: 0x6b52c9,
  waiting: 0xffc53d,
  failed: 0xff4d5e,
  recovering: 0xff7a1a,
};

function labelSprite(text: string, color: string, scale = 1) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 96;
  const ctx = canvas.getContext("2d")!;
  ctx.font = "bold 34px Segoe UI, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "rgba(8,5,3,0.65)";
  const w = ctx.measureText(text).width + 44;
  ctx.beginPath();
  ctx.roundRect((512 - w) / 2, 18, w, 60, 18);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.fillText(text.toUpperCase(), 256, 50);
  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false }),
  );
  sprite.scale.set(2.1 * scale, 0.4 * scale, 1);
  return sprite;
}

export function Vault3D({
  agents,
  states,
  selected,
  onSelect,
}: {
  agents: AgentInfo[];
  states: Record<string, string>;
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  const mountRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const agentsRef = useRef(agents);
  const statesRef = useRef(states);
  const selectedRef = useRef(selected);
  const selectCb = useRef(onSelect);

  agentsRef.current = agents;
  statesRef.current = states;
  selectedRef.current = selected;
  selectCb.current = onSelect;

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    const width = mount.clientWidth || 800;
    const height = mount.clientHeight || 560;

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x050303, 0.045);
    const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 200);
    camera.position.set(0, 3.2, 10.4);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.8));
    renderer.setClearColor(0x050303, 1);
    mount.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.minDistance = 6;
    controls.maxDistance = 22;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.45;
    controls.enablePan = false;

    // Star dust
    const starGeo = new THREE.BufferGeometry();
    const starPos = new Float32Array(1400 * 3);
    for (let i = 0; i < 1400; i++) {
      const r = 8 + Math.random() * 26;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPos[i * 3 + 1] = r * Math.cos(phi) * 0.7;
      starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
    const stars = new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({ color: 0xffc58a, size: 0.055, transparent: true, opacity: 0.55, depthWrite: false }),
    );
    scene.add(stars);

    // Core
    const core = new THREE.Group();
    scene.add(core);
    const coreIco = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.85, 1),
      new THREE.MeshBasicMaterial({ color: 0xffb257, wireframe: true, transparent: true, opacity: 0.9 }),
    );
    core.add(coreIco);
    const coreGlow = new THREE.Mesh(
      new THREE.SphereGeometry(0.62, 24, 24),
      new THREE.MeshBasicMaterial({ color: 0xff8a2e, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending }),
    );
    core.add(coreGlow);
    const nucleus = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 24, 24),
      new THREE.MeshBasicMaterial({ color: 0xffe0b0, transparent: true, opacity: 0.95 }),
    );
    core.add(nucleus);

    const coreLight = new THREE.PointLight(0xff9442, 60, 30, 2);
    core.add(coreLight);
    scene.add(new THREE.AmbientLight(0x442a12, 1.4));

    // Rings
    [4.2, 6.4].forEach((r, i) => {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(r, 0.012, 8, 160),
        new THREE.MeshBasicMaterial({ color: i ? 0x9c84ff : 0xff9442, transparent: true, opacity: 0.25 }),
      );
      ring.rotation.x = Math.PI / 2 + (i ? 0.14 : -0.08);
      core.add(ring);
    });

    // Agents
    const orbiters: {
      id: string;
      group: THREE.Group;
      body: THREE.Mesh;
      halo: THREE.Sprite;
      label: THREE.Sprite;
      baseAngle: number;
      radius: number;
      speed: number;
      baseColor: THREE.Color;
      link?: THREE.Mesh;
      curve?: THREE.CatmullRomCurve3;
      packet?: THREE.Mesh;
    }[] = [];

    const makeGlowTexture = (hex: number) => {
      const c = document.createElement("canvas");
      c.width = c.height = 128;
      const ctx = c.getContext("2d")!;
      const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
      const color = new THREE.Color(hex);
      g.addColorStop(0, `rgba(${Math.round(color.r * 255)},${Math.round(color.g * 255)},${Math.round(color.b * 255)},0.95)`);
      g.addColorStop(0.35, `rgba(${Math.round(color.r * 255)},${Math.round(color.g * 255)},${Math.round(color.b * 255)},0.35)`);
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 128, 128);
      return new THREE.CanvasTexture(c);
    };

    const linkGroup = new THREE.Group();
    scene.add(linkGroup);

    const buildAgents = () => {
      // clear existing
      orbiters.forEach((o) => {
        core.remove(o.group);
      });
      orbiters.length = 0;
      while (linkGroup.children.length) {
        const child = linkGroup.children.pop()!;
        (child as THREE.Mesh).geometry?.dispose?.();
        ((child as THREE.Mesh).material as THREE.Material)?.dispose?.();
      }

      const list = agentsRef.current.length
        ? agentsRef.current
        : [
            { id: "coordinator", name: "Victor", role: "" },
            { id: "document", name: "Document", role: "" },
            { id: "research", name: "Research", role: "" },
            { id: "writer", name: "Writer", role: "" },
            { id: "verification", name: "Verification", role: "" },
          ];

      list.forEach((agent, i) => {
        const isCore = agent.id === "coordinator";
        const hue = isCore ? 0xef862f : groupOf(agent).hex;
        const group = new THREE.Group();
        const radius = isCore ? 0 : i <= 3 ? 4.2 : 6.4;
        const baseAngle = (i / list.length) * Math.PI * 2;

        const body = new THREE.Mesh(
          new THREE.SphereGeometry(isCore ? 0.16 : 0.26, 24, 24),
          new THREE.MeshBasicMaterial({ color: hue }),
        );
        group.add(body);

        const halo = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: makeGlowTexture(hue),
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        );
        halo.scale.setScalar(isCore ? 2.3 : 1.9);
        group.add(halo);

        const label = labelSprite(isCore ? "VICTOR" : agent.name, `#${new THREE.Color(hue).getHexString()}`, isCore ? 1.05 : 0.85);
        label.position.set(0, isCore ? 1.5 : 0.58, 0);
        group.add(label);

        // node ring
        const nodeRing = new THREE.Mesh(
          new THREE.RingGeometry(0.38, 0.42, 40),
          new THREE.MeshBasicMaterial({ color: hue, transparent: true, opacity: 0.5, side: THREE.DoubleSide }),
        );
        nodeRing.rotation.x = Math.PI / 2;
        group.add(nodeRing);

        const pos = new THREE.Vector3(
          Math.cos(baseAngle) * radius,
          isCore ? 0 : Math.sin(baseAngle * 1.6) * 0.5,
          Math.sin(baseAngle) * radius,
        );
        group.position.copy(pos);
        core.add(group);

        // link from Victor to the agent, with a small packet that travels on real work
        let link: THREE.Mesh | undefined;
        let curve: THREE.CatmullRomCurve3 | undefined;
        let packet: THREE.Mesh | undefined;
        if (!isCore) {
          curve = new THREE.CatmullRomCurve3([
            new THREE.Vector3(0, 0, 0),
            pos.clone().multiplyScalar(0.35).setY(pos.y * 0.4 + 0.35),
            pos.clone().multiplyScalar(0.75),
            pos,
          ]);
          link = new THREE.Mesh(
            new THREE.TubeGeometry(curve, 40, 0.008, 6, false),
            new THREE.MeshBasicMaterial({ color: hue, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending }),
          );
          linkGroup.add(link);
          packet = new THREE.Mesh(
            new THREE.SphereGeometry(0.07, 12, 12),
            new THREE.MeshBasicMaterial({ color: hue, transparent: true, opacity: 0, blending: THREE.AdditiveBlending }),
          );
          packet.visible = false;
          linkGroup.add(packet);
        }

        orbiters.push({
          id: agent.id,
          group,
          body,
          halo,
          label,
          baseAngle,
          radius: radius || 0.01,
          speed: isCore ? 0 : 0.04 + (i % 3) * 0.012,
          baseColor: new THREE.Color(hue),
          link,
          curve,
          packet,
        });
      });
    };

    buildAgents();

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();

    const onPointer = (event: PointerEvent, click: boolean) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(orbiters.map((o) => o.group), true);
      if (hits.length) {
        let obj: THREE.Object3D | null = hits[0].object;
        let found: string | null = null;
        while (obj) {
          const match = orbiters.find((o) => o.group === obj);
          if (match) {
            found = match.id;
            break;
          }
          obj = obj.parent;
        }
        setHovered(found);
        if (click) selectCb.current(found === selectedRef.current ? null : found);
      } else if (click) {
        selectCb.current(null);
      } else {
        setHovered(null);
      }
    };

    const onMove = (e: PointerEvent) => onPointer(e, false);
    const onClick = (e: PointerEvent) => onPointer(e, true);
    renderer.domElement.addEventListener("pointermove", onMove);
    renderer.domElement.addEventListener("pointerdown", onClick);

    // Rebuild when agent list changes size
    let lastAgentKey = agentsRef.current.map((a) => a.id).join("|");
    const clock = new THREE.Clock();
    let raf = 0;
    let disposed = false;

    const animate = () => {
      if (disposed) return;
      raf = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();

      const key = agentsRef.current.map((a) => a.id).join("|");
      if (key !== lastAgentKey) {
        lastAgentKey = key;
        buildAgents();
      }

      coreIco.rotation.y = t * 0.35;
      coreIco.rotation.x = Math.sin(t * 0.3) * 0.3;
      coreGlow.scale.setScalar(1 + Math.sin(t * 2.1) * 0.06);
      nucleus.scale.setScalar(1 + Math.sin(t * 3.4) * 0.07);
      stars.rotation.y = t * 0.01;

      orbiters.forEach((o) => {
        const state = (statesRef.current[o.id] || "sleeping") as AgentState;
        const color = STATE_COLORS[state] ?? 0x6b52c9;
        const isSelected = selectedRef.current === o.id;
        const isHovered = hovered === o.id;
        const working = state === "working";

        if (o.radius > 0.1) {
          const angle = o.baseAngle + t * o.speed * (working ? 2.4 : 1);
          o.group.position.set(
            Math.cos(angle) * o.radius,
            Math.sin(angle * 1.6) * 0.5,
            Math.sin(angle) * o.radius,
          );
        }

        const bodyMat = o.body.material as THREE.MeshBasicMaterial;
        bodyMat.color.setHex(color);
        const haloMat = o.halo.material as THREE.SpriteMaterial;
        (haloMat.color as THREE.Color).setHex(color);
        haloMat.opacity = working ? 0.9 : state === "sleeping" ? 0.35 : 0.6;

        const scale =
          1 +
          (working ? 0.35 * Math.abs(Math.sin(t * 6 + o.baseAngle)) : 0) +
          (state === "failed" ? 0.25 * Math.abs(Math.sin(t * 14)) : 0) +
          (isSelected || isHovered ? 0.4 : 0);
        o.body.scale.setScalar(scale);
        o.halo.scale.setScalar((o.radius > 0.1 ? 1.9 : 2.3) * scale);
        o.group.lookAt(camera.position.x, o.group.position.y + 0.6, camera.position.z);

        // Link and packet react to the real state of this agent.
        if (o.link) {
          const mat = o.link.material as THREE.MeshBasicMaterial;
          const hot = isSelected || isHovered;
          mat.opacity = hot ? 0.7 : working ? 0.42 + 0.14 * Math.sin(t * 5) : 0.12 + 0.04 * Math.sin(t * 2 + o.baseAngle);
          mat.color.setHex(hot ? 0xffd9a8 : color);
        }
        if (o.packet && o.curve) {
          const show = working || isSelected || isHovered;
          o.packet.visible = show;
          if (show) {
            const u = working ? (t * 0.55 + o.baseAngle) % 1 : 0.5;
            o.packet.position.copy(o.curve.getPointAt(u));
            (o.packet.material as THREE.MeshBasicMaterial).opacity = working ? 0.95 : 0.6;
          }
        }
      });

      coreGlow.visible = true;
      coreLight.intensity = 45 + Math.sin(t * 2) * 12;

      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const resize = () => {
      const w = mount.clientWidth || 800;
      const h = mount.clientHeight || 560;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener("resize", resize);
    const ro = new ResizeObserver(resize);
    ro.observe(mount);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("resize", resize);
      renderer.domElement.removeEventListener("pointermove", onMove);
      renderer.domElement.removeEventListener("pointerdown", onClick);
      controls.dispose();
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose?.();
        const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
        mats.forEach((m) => {
          const anyMat = m as THREE.Material & { map?: THREE.Texture };
          anyMat.map?.dispose();
          m.dispose();
        });
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="vault-stage" ref={mountRef}>
      <div className="vault-overlay" />
      <div className="vault-hint">drag to orbit · scroll to zoom · click an agent</div>
      <div className="vault-core-label">Victor Intelligence Core</div>
      <div className="vault-legend">
        <span><i style={{ background: "#FF8A2E" }} />working</span>
        <span><i style={{ background: "#12B5A5" }} />standby</span>
        <span><i style={{ background: "#6B52C9" }} />sleeping</span>
        <span><i style={{ background: "#FFC53D" }} />waiting</span>
        <span><i style={{ background: "#FF4D5E" }} />failed</span>
      </div>
      {hovered && !selected && <span className="visually-hidden">{hovered}</span>}
    </div>
  );
}
