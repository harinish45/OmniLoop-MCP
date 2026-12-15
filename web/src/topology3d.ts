import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { BreakerState, McpServerNode } from './gatewaySim';

export interface TopologyCallbacks {
  onSelectServer: (serverId: string) => void;
  onHoverServer: (serverId: string | null, x: number, y: number) => void;
}

interface ServerNodeVisual {
  serverId: string;
  baseColor: THREE.Color;
  orbitRadius: number;
  baseAngle: number;
  tiltY: number;
  group: THREE.Group;
  coreMesh: THREE.Mesh;
  ringMesh: THREE.Mesh;
  hitMesh: THREE.Mesh;
  arcLine: THREE.Line;
  arcCurve: THREE.QuadraticBezierCurve3;
  breakerState: BreakerState;
  pulseBoost: number;
}

interface PacketPulse {
  mesh: THREE.Mesh;
  curve: THREE.QuadraticBezierCurve3;
  progress: number;
  speed: number;
  direction: 1 | -1;
  roundTrip: boolean;
}

const ARC_SEGMENTS = 32;

const STATE_COLORS: Record<BreakerState, number> = {
  CLOSED: 0x10b981,
  HALF_OPEN: 0xf59e0b,
  OPEN: 0xf43f5e
};

export class Topology3DScene {
  private readonly container: HTMLElement;
  private readonly callbacks: TopologyCallbacks;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly controls: OrbitControls;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2(-99, -99);
  private readonly resizeObserver: ResizeObserver;

  private readonly hostGroup = new THREE.Group();
  private readonly hostInner: THREE.Mesh;
  private readonly hostCage: THREE.Mesh;
  private readonly hostRingA: THREE.Mesh;
  private readonly hostRingB: THREE.Mesh;

  private readonly nodes = new Map<string, ServerNodeVisual>();
  private readonly hitMeshes: THREE.Object3D[] = [];
  private readonly packets: PacketPulse[] = [];

  private selectedServerId: string | null = null;
  private hoveredServerId: string | null = null;
  private autoRotate = true;
  private reducedMotion = false;
  private animationFrameId = 0;
  private lastTime = performance.now();
  private ambientTimer = 0;
  private disposed = false;

  constructor(
    container: HTMLElement,
    servers: McpServerNode[],
    callbacks: TopologyCallbacks,
    initialReducedMotion: boolean
  ) {
    this.container = container;
    this.callbacks = callbacks;
    this.reducedMotion = initialReducedMotion;

    this.scene = new THREE.Scene();

    const width = Math.max(container.clientWidth, 300);
    const height = Math.max(container.clientHeight, 300);

    this.camera = new THREE.PerspectiveCamera(46, width / height, 0.1, 120);
    this.camera.position.set(0, 5.4, 11.4);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.minDistance = 5.5;
    this.controls.maxDistance = 20;
    this.controls.maxPolarAngle = Math.PI * 0.78;
    this.controls.autoRotate = !this.reducedMotion && this.autoRotate;
    this.controls.autoRotateSpeed = 0.65;

    // Lighting
    const ambient = new THREE.AmbientLight(0x94a3b8, 0.9);
    const keyLight = new THREE.PointLight(0x22d3ee, 28, 32);
    keyLight.position.set(4, 6, 5);
    const fillLight = new THREE.PointLight(0x818cf8, 20, 30);
    fillLight.position.set(-6, -3, -5);
    this.scene.add(ambient, keyLight, fillLight);

    // Subtle spatial reference grid + starfield
    const grid = new THREE.GridHelper(20, 20, 0x1e293b, 0x0f172a);
    grid.position.y = -2.4;
    this.scene.add(grid);
    this.scene.add(this.buildStarfield());

    // Central OmniLoop Host Core
    const innerGeo = new THREE.IcosahedronGeometry(0.95, 1);
    const innerMat = new THREE.MeshStandardMaterial({
      color: 0x0ea5e9,
      emissive: 0x0891b2,
      emissiveIntensity: 0.95,
      metalness: 0.45,
      roughness: 0.2,
      flatShading: true
    });
    this.hostInner = new THREE.Mesh(innerGeo, innerMat);

    const cageGeo = new THREE.IcosahedronGeometry(1.38, 1);
    const cageMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      wireframe: true,
      transparent: true,
      opacity: 0.36
    });
    this.hostCage = new THREE.Mesh(cageGeo, cageMat);

    const ringGeoA = new THREE.TorusGeometry(1.78, 0.024, 12, 72);
    const ringMatA = new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.55 });
    this.hostRingA = new THREE.Mesh(ringGeoA, ringMatA);
    this.hostRingA.rotation.x = Math.PI * 0.42;

    const ringGeoB = new THREE.TorusGeometry(2.08, 0.018, 12, 72);
    const ringMatB = new THREE.MeshBasicMaterial({ color: 0x818cf8, transparent: true, opacity: 0.4 });
    this.hostRingB = new THREE.Mesh(ringGeoB, ringMatB);
    this.hostRingB.rotation.x = -Math.PI * 0.34;
    this.hostRingB.rotation.y = Math.PI * 0.25;

    this.hostGroup.add(this.hostInner, this.hostCage, this.hostRingA, this.hostRingB);
    this.scene.add(this.hostGroup);

    // Federated MCP Server Nodes
    this.buildServerNodes(servers);

    // Events
    this.renderer.domElement.addEventListener('pointermove', this.handlePointerMove);
    this.renderer.domElement.addEventListener('pointerleave', this.handlePointerLeave);
    this.renderer.domElement.addEventListener('click', this.handleClick);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    this.animate();
  }

  private buildStarfield(): THREE.Points {
    const count = 180;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 30;
      positions[i * 3 + 1] = (Math.random() - 0.5) * 16 + 1;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 30;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({ color: 0x64748b, size: 0.06, transparent: true, opacity: 0.55 });
    return new THREE.Points(geo, mat);
  }

  private buildServerNodes(servers: McpServerNode[]): void {
    const total = Math.max(servers.length, 1);
    servers.forEach((srv, idx) => {
      const baseAngle = (idx / total) * Math.PI * 2;
      const orbitRadius = 4.35 + (idx % 2) * 0.45;
      const tiltY = (idx % 2 === 0 ? 1 : -1) * 0.55;
      const pos = this.computeOrbitPos(baseAngle, orbitRadius, tiltY);

      const group = new THREE.Group();
      group.position.copy(pos);

      const baseColor = new THREE.Color(srv.color);
      const coreGeo = new THREE.OctahedronGeometry(0.42, 1);
      const coreMat = new THREE.MeshStandardMaterial({
        color: baseColor,
        emissive: baseColor,
        emissiveIntensity: 0.55,
        metalness: 0.35,
        roughness: 0.25
      });
      const coreMesh = new THREE.Mesh(coreGeo, coreMat);

      const ringGeo = new THREE.TorusGeometry(0.64, 0.03, 10, 48);
      const ringMat = new THREE.MeshBasicMaterial({
        color: STATE_COLORS[srv.breakerState],
        transparent: true,
        opacity: 0.85
      });
      const ringMesh = new THREE.Mesh(ringGeo, ringMat);
      ringMesh.rotation.x = Math.PI / 2;

      const hitGeo = new THREE.SphereGeometry(0.85, 12, 12);
      const hitMat = new THREE.MeshBasicMaterial({ visible: false });
      const hitMesh = new THREE.Mesh(hitGeo, hitMat);
      hitMesh.userData = { serverId: srv.id };
      this.hitMeshes.push(hitMesh);

      group.add(coreMesh, ringMesh, hitMesh);
      this.scene.add(group);

      // Curved Bezier arc from Host Core (0,0,0) to server node
      const arcCurve = this.makeArcCurve(pos);
      const arcPoints = arcCurve.getPoints(ARC_SEGMENTS);
      const arcGeo = new THREE.BufferGeometry().setFromPoints(arcPoints);
      const arcMat = new THREE.LineBasicMaterial({
        color: baseColor,
        transparent: true,
        opacity: 0.38
      });
      const arcLine = new THREE.Line(arcGeo, arcMat);
      this.scene.add(arcLine);

      this.nodes.set(srv.id, {
        serverId: srv.id,
        baseColor,
        orbitRadius,
        baseAngle,
        tiltY,
        group,
        coreMesh,
        ringMesh,
        hitMesh,
        arcLine,
        arcCurve,
        breakerState: srv.breakerState,
        pulseBoost: 0
      });
    });
  }

  private computeOrbitPos(angle: number, radius: number, tiltY: number): THREE.Vector3 {
    return new THREE.Vector3(
      Math.cos(angle) * radius,
      Math.sin(angle * 2) * 0.45 + tiltY,
      Math.sin(angle) * radius
    );
  }

  private makeArcCurve(targetPos: THREE.Vector3): THREE.QuadraticBezierCurve3 {
    const mid = targetPos.clone().multiplyScalar(0.5);
    mid.y += 1.25;
    return new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 0, 0), mid, targetPos.clone());
  }

  public syncServers(servers: McpServerNode[], selectedServerId: string | null): void {
    this.selectedServerId = selectedServerId;
    for (const srv of servers) {
      const vis = this.nodes.get(srv.id);
      if (!vis) continue;
      vis.breakerState = srv.breakerState;
      const ringMat = vis.ringMesh.material as THREE.MeshBasicMaterial;
      const coreMat = vis.coreMesh.material as THREE.MeshStandardMaterial;
      const arcMat = vis.arcLine.material as THREE.LineBasicMaterial;

      const isSelected = srv.id === selectedServerId;
      if (srv.breakerState === 'OPEN') {
        ringMat.color.setHex(STATE_COLORS.OPEN);
        coreMat.emissive.setHex(STATE_COLORS.OPEN);
        arcMat.color.setHex(STATE_COLORS.OPEN);
        arcMat.opacity = isSelected ? 0.8 : 0.32;
      } else if (srv.breakerState === 'HALF_OPEN') {
        ringMat.color.setHex(STATE_COLORS.HALF_OPEN);
        coreMat.emissive.setHex(STATE_COLORS.HALF_OPEN);
        arcMat.color.setHex(STATE_COLORS.HALF_OPEN);
        arcMat.opacity = isSelected ? 0.85 : 0.45;
      } else {
        ringMat.color.setHex(isSelected ? 0x22d3ee : STATE_COLORS.CLOSED);
        coreMat.emissive.copy(vis.baseColor);
        arcMat.color.copy(vis.baseColor);
        arcMat.opacity = isSelected ? 0.85 : 0.42;
      }

      const scale = isSelected ? 1.26 : 1.0;
      vis.group.scale.setScalar(scale);
    }
  }

  public spawnPacket(serverId: string, outcome: 'ok' | 'cache' | 'warn' | 'error'): void {
    const vis = this.nodes.get(serverId);
    if (!vis) return;
    vis.pulseBoost = 1.0;

    if (this.reducedMotion) return;

    const colorMap: Record<typeof outcome, number> = {
      ok: 0x22d3ee,
      cache: 0x10b981,
      warn: 0xf59e0b,
      error: 0xf43f5e
    };

    const geo = new THREE.SphereGeometry(0.11, 10, 10);
    const mat = new THREE.MeshBasicMaterial({ color: colorMap[outcome] });
    const mesh = new THREE.Mesh(geo, mat);
    this.scene.add(mesh);

    this.packets.push({
      mesh,
      curve: vis.arcCurve,
      progress: 0,
      speed: outcome === 'cache' ? 2.4 : 1.55,
      direction: 1,
      roundTrip: outcome !== 'error'
    });
  }

  public setAutoRotate(enabled: boolean): void {
    this.autoRotate = enabled;
    this.controls.autoRotate = enabled && !this.reducedMotion;
  }

  public setReducedMotion(enabled: boolean): void {
    this.reducedMotion = enabled;
    this.controls.autoRotate = this.autoRotate && !enabled;
    if (enabled) {
      while (this.packets.length > 0) {
        const p = this.packets.pop()!;
        this.scene.remove(p.mesh);
        p.mesh.geometry.dispose();
        (p.mesh.material as THREE.Material).dispose();
      }
    }
  }

  public resetCamera(): void {
    this.camera.position.set(0, 5.4, 11.4);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
  }

  private handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(this.container.clientWidth, 280);
    const height = Math.max(this.container.clientHeight, 280);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  private updatePointer(ev: PointerEvent | MouseEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private pickServer(): string | null {
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.hitMeshes, false);
    const hit = hits[0];
    if (!hit) return null;
    const id = hit.object.userData['serverId'];
    return typeof id === 'string' ? id : null;
  }

  private handlePointerMove = (ev: PointerEvent): void => {
    this.updatePointer(ev);
    const serverId = this.pickServer();
    this.hoveredServerId = serverId;
    this.renderer.domElement.style.cursor = serverId ? 'pointer' : 'grab';
    const rect = this.container.getBoundingClientRect();
    this.callbacks.onHoverServer(serverId, ev.clientX - rect.left, ev.clientY - rect.top);
  };

  private handlePointerLeave = (): void => {
    this.hoveredServerId = null;
    this.renderer.domElement.style.cursor = 'grab';
    this.callbacks.onHoverServer(null, 0, 0);
  };

  private handleClick = (ev: MouseEvent): void => {
    this.updatePointer(ev);
    const serverId = this.pickServer();
    if (serverId) {
      this.callbacks.onSelectServer(serverId);
    }
  };

  private animate = (): void => {
    if (this.disposed) return;
    this.animationFrameId = requestAnimationFrame(this.animate);

    const now = performance.now();
    const dt = Math.min((now - this.lastTime) / 1000, 0.05);
    this.lastTime = now;

    if (!this.reducedMotion) {
      this.hostInner.rotation.y += dt * 0.45;
      this.hostInner.rotation.x += dt * 0.18;
      this.hostCage.rotation.y -= dt * 0.25;
      this.hostRingA.rotation.z += dt * 0.4;
      this.hostRingB.rotation.z -= dt * 0.32;

      const t = now * 0.00018;
      for (const vis of this.nodes.values()) {
        const angle = vis.baseAngle + t;
        const pos = this.computeOrbitPos(angle, vis.orbitRadius, vis.tiltY);
        vis.group.position.copy(pos);
        vis.coreMesh.rotation.y += dt * 0.6;
        vis.ringMesh.rotation.z += dt * (vis.breakerState === 'OPEN' ? 0.1 : 0.7);

        if (vis.pulseBoost > 0) {
          vis.pulseBoost = Math.max(0, vis.pulseBoost - dt * 1.6);
        }
        const hoverScale = vis.serverId === this.hoveredServerId ? 1.15 : 1.0;
        const selectedScale = vis.serverId === this.selectedServerId ? 1.2 : 1.0;
        vis.group.scale.setScalar(Math.max(hoverScale, selectedScale) + vis.pulseBoost * 0.16);

        // Update arc geometry in-place to follow orbital drift
        const mid = pos.clone().multiplyScalar(0.5);
        mid.y += 1.25;
        vis.arcCurve.v1.copy(mid);
        vis.arcCurve.v2.copy(pos);
        const posAttr = vis.arcLine.geometry.getAttribute('position') as THREE.BufferAttribute;
        const pts = vis.arcCurve.getPoints(ARC_SEGMENTS);
        for (let i = 0; i < pts.length && i < posAttr.count; i++) {
          const pt = pts[i]!;
          posAttr.setXYZ(i, pt.x, pt.y, pt.z);
        }
        posAttr.needsUpdate = true;
      }

      // Ambient telemetry heartbeat every ~1.8s
      this.ambientTimer += dt;
      if (this.ambientTimer > 1.8 && this.packets.length < 6) {
        this.ambientTimer = 0;
        const healthy = Array.from(this.nodes.values()).filter((n) => n.breakerState === 'CLOSED');
        if (healthy.length > 0) {
          const pick = healthy[Math.floor(Math.random() * healthy.length)]!;
          this.spawnPacket(pick.serverId, 'ok');
        }
      }

      // Update active packet pulses
      for (let i = this.packets.length - 1; i >= 0; i--) {
        const pkt = this.packets[i]!;
        pkt.progress += dt * pkt.speed * pkt.direction;

        if (pkt.direction === 1 && pkt.progress >= 1) {
          if (pkt.roundTrip) {
            pkt.direction = -1;
            pkt.progress = 1;
          } else {
            this.removePacket(i);
            continue;
          }
        } else if (pkt.direction === -1 && pkt.progress <= 0) {
          this.removePacket(i);
          continue;
        }

        const clamped = Math.max(0, Math.min(1, pkt.progress));
        pkt.mesh.position.copy(pkt.curve.getPoint(clamped));
      }
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  private removePacket(index: number): void {
    const pkt = this.packets[index];
    if (!pkt) return;
    this.scene.remove(pkt.mesh);
    pkt.mesh.geometry.dispose();
    (pkt.mesh.material as THREE.Material).dispose();
    this.packets.splice(index, 1);
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.animationFrameId);
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('pointermove', this.handlePointerMove);
    this.renderer.domElement.removeEventListener('pointerleave', this.handlePointerLeave);
    this.renderer.domElement.removeEventListener('click', this.handleClick);
    this.controls.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
