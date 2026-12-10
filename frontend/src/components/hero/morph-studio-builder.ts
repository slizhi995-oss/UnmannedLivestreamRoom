import * as THREE from 'three';
import {
  createChatChipTexture,
  createDualLiveScreenController,
  createFabricWeaveTexture,
  createHeldProductTexture,
  createHumanPromoSignTexture,
  createKnowledgeCardTexture,
  createMorphFloorMaterial,
  createParcelBoxTexture,
  createProductTagTexture,
  createSoftParticleTexture,
} from './morph-textures';
import {
  createSculptedHairGeometry,
  createSculptedHeadGeometry,
  createSculptedTorsoGeometry,
  createTaperedSleeve,
} from './sculpted-human';

export interface MorphStudioController {
  update: (elapsed: number, progress: number) => void;
  dispose: () => void;
}

function setGroupOpacity(group: THREE.Group, opacity: number) {
  group.visible = opacity > 0.015;
  if (!group.visible) return;
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      mats.forEach((m) => {
        if (m.userData.baseOpacity === undefined) {
          m.userData.baseOpacity = m.opacity ?? 1;
        }
        m.transparent = true;
        m.opacity = m.userData.baseOpacity * opacity;
      });
    }
  });
}

export function buildMorphStudioScene(scene: THREE.Scene): MorphStudioController {
  const root = new THREE.Group();
  scene.add(root);

  const disposableTextures: THREE.Texture[] = [];
  const trackTex = <T extends THREE.Texture>(t: T): T => {
    disposableTextures.push(t);
    return t;
  };

  const stagePos = new THREE.Vector3(0.88, 0, 0.12);

  // =========================================================
  // 1. SHARED FLOOR & BACKGROUND DUAL-MODE MONITOR
  // =========================================================
  const floorMat = createMorphFloorMaterial();
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(18, 14), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  root.add(floor);

  const screenCtrl = createDualLiveScreenController();
  trackTex(screenCtrl.texture);
  const backdropScreenGroup = new THREE.Group();
  backdropScreenGroup.position.set(1.15, 1.76, -1.28);
  backdropScreenGroup.rotation.y = -0.22;
  root.add(backdropScreenGroup);

  const screenFrame = new THREE.Mesh(
    new THREE.BoxGeometry(1.52, 0.96, 0.04),
    new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.4, metalness: 0.7 })
  );
  backdropScreenGroup.add(screenFrame);

  const screenFace = new THREE.Mesh(
    new THREE.PlaneGeometry(1.44, 0.88),
    new THREE.MeshBasicMaterial({ map: screenCtrl.texture })
  );
  screenFace.position.z = 0.025;
  backdropScreenGroup.add(screenFace);

  // =========================================================
  // 2. STAGE A: TRADITIONAL HUMAN LIVESTREAMER
  // =========================================================
  const humanGroup = new THREE.Group();
  humanGroup.position.copy(stagePos);
  humanGroup.rotation.y = -0.24;
  root.add(humanGroup);

  const humanDesk = new THREE.Mesh(
    new THREE.BoxGeometry(1.95, 0.76, 0.84),
    new THREE.MeshStandardMaterial({ color: '#3b1d14', roughness: 0.72 })
  );
  humanDesk.position.set(0, 0.38, 0.15);
  humanDesk.receiveShadow = true;
  humanGroup.add(humanDesk);

  const promoTex = trackTex(createHumanPromoSignTexture());
  const promoSign = new THREE.Mesh(
    new THREE.PlaneGeometry(0.78, 0.48),
    new THREE.MeshBasicMaterial({ map: promoTex, transparent: true })
  );
  promoSign.position.set(0.08, 0.54, 0.58);
  humanGroup.add(promoSign);

  const parcelTex = trackTex(createParcelBoxTexture());
  const parcelMat = new THREE.MeshStandardMaterial({ map: parcelTex, roughness: 0.85, transparent: true });
  const parcelConfigs: Array<{ pos: [number, number, number]; size: [number, number, number]; rotY: number }> = [
    { pos: [-0.68, 0.91, 0.08], size: [0.34, 0.3, 0.3], rotY: 0.18 },
    { pos: [-0.66, 1.18, 0.06], size: [0.28, 0.24, 0.26], rotY: -0.25 },
    { pos: [-0.4, 0.88, 0.24], size: [0.26, 0.22, 0.24], rotY: 0.35 },
    { pos: [0.68, 0.92, 0.12], size: [0.32, 0.32, 0.28], rotY: -0.22 },
    { pos: [0.72, 1.2, 0.08], size: [0.24, 0.24, 0.24], rotY: 0.42 },
  ];
  parcelConfigs.forEach((p) => {
    const box = new THREE.Mesh(new THREE.BoxGeometry(...p.size), parcelMat.clone());
    box.position.set(...p.pos);
    box.rotation.y = p.rotY;
    humanGroup.add(box);
  });

  const humanPhoneRig = new THREE.Group();
  humanPhoneRig.position.set(-0.46, 0.76, 0.46);
  humanPhoneRig.rotation.y = 0.25;
  humanGroup.add(humanPhoneRig);
  const rigPole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.012, 0.018, 0.44, 12),
    new THREE.MeshStandardMaterial({ color: '#1f2937', metalness: 0.7, transparent: true })
  );
  rigPole.position.y = 0.22;
  humanPhoneRig.add(rigPole);
  const warmRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.12, 0.015, 12, 32),
    new THREE.MeshBasicMaterial({ color: '#fff3db', transparent: true })
  );
  warmRing.position.y = 0.48;
  humanPhoneRig.add(warmRing);

  const faceFillLight = new THREE.PointLight('#ffdfc4', 2.4, 2.2, 1.5);
  faceFillLight.position.set(-0.22, 1.32, 0.45);
  humanGroup.add(faceFillLight);

  const mug = new THREE.Mesh(
    new THREE.CylinderGeometry(0.042, 0.038, 0.1, 18),
    new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.3, transparent: true })
  );
  mug.position.set(0.32, 0.81, 0.36);
  humanGroup.add(mug);

  // Sculpted Realistic Human Broadcaster
  const humanAnchor = new THREE.Group();
  humanAnchor.position.set(0.08, 0.71, -0.22);
  humanAnchor.rotation.y = -0.28;
  humanGroup.add(humanAnchor);

  const hostChairBack = new THREE.Mesh(
    new THREE.BoxGeometry(0.42, 0.56, 0.05),
    new THREE.MeshStandardMaterial({ color: '#1a1518', roughness: 0.85, transparent: true })
  );
  hostChairBack.position.set(0, 0.25, -0.22);
  hostChairBack.rotation.x = -0.14;
  humanAnchor.add(hostChairBack);

  const fabricTex = trackTex(createFabricWeaveTexture());
  const hoodieMat = new THREE.MeshStandardMaterial({
    map: fabricTex,
    bumpMap: fabricTex,
    bumpScale: 0.0045,
    roughness: 0.82,
    transparent: true,
  });
  const teeMat = new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.78, transparent: true });
  const skinMat = new THREE.MeshPhysicalMaterial({
    color: '#dfa582',
    roughness: 0.52,
    sheen: 0.35,
    sheenColor: new THREE.Color('#ffbfa0'),
    transparent: true,
  });
  const hairMat = new THREE.MeshStandardMaterial({
    color: '#16110f',
    roughness: 0.55,
    metalness: 0.08,
    transparent: true,
  });
  const darkMetalMat = new THREE.MeshStandardMaterial({
    color: '#1e293b',
    metalness: 0.8,
    roughness: 0.28,
    transparent: true,
  });

  const humanBody = new THREE.Group();
  humanBody.rotation.x = 0.07;
  humanAnchor.add(humanBody);

  const torso = new THREE.Mesh(createSculptedTorsoGeometry(), hoodieMat);
  torso.position.y = 0.22;
  torso.castShadow = true;
  torso.receiveShadow = true;
  humanBody.add(torso);

  const innerTee = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.08, 0.07, 22), teeMat);
  innerTee.position.set(0, 0.43, 0.015);
  humanBody.add(innerTee);

  const hoodDrape = new THREE.Mesh(new THREE.TorusGeometry(0.112, 0.036, 14, 28), hoodieMat);
  hoodDrape.rotation.x = Math.PI / 2 + 0.28;
  hoodDrape.position.set(0, 0.415, -0.02);
  humanBody.add(hoodDrape);

  const lavMic = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.034, 0.012), darkMetalMat);
  lavMic.position.set(-0.06, 0.36, 0.12);
  humanBody.add(lavMic);

  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.064, 0.14, 20), skinMat);
  neck.position.set(0, 0.47, 0.018);
  neck.rotation.x = 0.12;
  humanBody.add(neck);

  const humanHead = new THREE.Group();
  humanHead.position.set(0, 0.605, 0.032);
  humanBody.add(humanHead);

  const headMesh = new THREE.Mesh(createSculptedHeadGeometry(), skinMat);
  headMesh.castShadow = true;
  headMesh.receiveShadow = true;
  humanHead.add(headMesh);

  [-0.104, 0.104].forEach((ex) => {
    const ear = new THREE.Mesh(new THREE.SphereGeometry(0.024, 12, 12), skinMat);
    ear.scale.set(0.42, 1.15, 0.72);
    ear.position.set(ex, -0.012, -0.008);
    humanHead.add(ear);
  });

  const hairMesh = new THREE.Mesh(createSculptedHairGeometry(), hairMat);
  hairMesh.position.set(0, 0.032, -0.012);
  hairMesh.rotation.x = -0.14;
  hairMesh.castShadow = true;
  humanHead.add(hairMesh);

  [-0.041, 0.041].forEach((gx) => {
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.025, 0.0028, 8, 24), darkMetalMat);
    rim.position.set(gx, 0.008, 0.123);
    humanHead.add(rim);
  });
  const glassBridge = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.0035, 0.0035), darkMetalMat);
  glassBridge.position.set(0, 0.01, 0.125);
  humanHead.add(glassBridge);

  const upVec = new THREE.Vector3(0, 1, 0);
  function buildSeamlessArm(points: THREE.Vector3[], sideSign: number) {
    const armGroup = new THREE.Group();
    humanBody.add(armGroup);

    const { geometry, endPoint, endTangent } = createTaperedSleeve(points, 0.072, 0.055, 0.036);
    const sleeveMesh = new THREE.Mesh(geometry, hoodieMat);
    sleeveMesh.castShadow = true;
    armGroup.add(sleeveMesh);

    const wristGroup = new THREE.Group();
    wristGroup.position.copy(endPoint);
    wristGroup.quaternion.setFromUnitVectors(upVec, endTangent);
    armGroup.add(wristGroup);

    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.039, 0.028, 18), hoodieMat);
    cuff.position.y = -0.008;
    wristGroup.add(cuff);

    const wristStem = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.027, 0.048, 14), skinMat);
    wristStem.position.y = 0.018;
    wristGroup.add(wristStem);

    const hand = new THREE.Group();
    hand.position.set(0, 0.052, 0);
    wristGroup.add(hand);

    const palm = new THREE.Mesh(new THREE.SphereGeometry(0.032, 14, 12), skinMat);
    palm.scale.set(0.88, 1.05, 0.54);
    hand.add(palm);

    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.0075, 0.024, 4, 8), skinMat);
    thumb.position.set(-sideSign * 0.028, 0.006, 0.008);
    thumb.rotation.z = sideSign * 0.55;
    hand.add(thumb);

    [-0.017, -0.006, 0.006, 0.017].forEach((fx, i) => {
      const finger = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.0062, 0.028 - Math.abs(i - 1.5) * 0.004, 4, 8),
        skinMat
      );
      finger.position.set(fx, 0.034, 0.004);
      finger.rotation.x = 0.16;
      hand.add(finger);
    });

    return { armGroup, wristGroup, hand };
  }

  const leftArm = buildSeamlessArm(
    [
      new THREE.Vector3(-0.095, 0.305, -0.01),
      new THREE.Vector3(-0.165, 0.285, 0.01),
      new THREE.Vector3(-0.215, 0.165, 0.08),
      new THREE.Vector3(-0.185, 0.185, 0.2),
      new THREE.Vector3(-0.145, 0.255, 0.295),
    ],
    -1
  );

  const heldProduct = new THREE.Mesh(
    new THREE.BoxGeometry(0.145, 0.175, 0.092),
    new THREE.MeshStandardMaterial({
      map: trackTex(createHeldProductTexture()),
      roughness: 0.35,
      transparent: true,
    })
  );
  heldProduct.position.set(0.03, 0.04, 0.038);
  heldProduct.rotation.set(-0.4, 0.25, 0);
  heldProduct.castShadow = true;
  leftArm.hand.add(heldProduct);

  const rightArm = buildSeamlessArm(
    [
      new THREE.Vector3(0.095, 0.305, -0.01),
      new THREE.Vector3(0.165, 0.285, 0.01),
      new THREE.Vector3(0.215, 0.155, 0.07),
      new THREE.Vector3(0.195, 0.175, 0.19),
      new THREE.Vector3(0.16, 0.245, 0.275),
    ],
    1
  );

  const leftArmGroup = leftArm.armGroup;
  const rightArmGroup = rightArm.armGroup;

  const hostRimLight = new THREE.SpotLight('#ff9b54', 5.5, 4.5, 0.65, 0.6);
  hostRimLight.position.set(0.65, 1.85, -0.85);
  hostRimLight.target = humanAnchor;
  humanGroup.add(hostRimLight);

  const humanChatConfigs: Array<{ user: string; msg: string; tag: string; pos: [number, number, number]; rot: number }> = [
    { user: '家人们冲鸭', msg: '3、2、1 上链接！再加500单！', tag: '🔥 热抢', pos: [-0.62, 1.72, 0.08], rot: 0.08 },
    { user: '铁粉小王', msg: '主播嗓子都快喊哑了 冲了冲了！', tag: '爆单中', pos: [0.62, 1.56, 0.14], rot: -0.12 },
  ];

  const humanChats = humanChatConfigs.map((c, idx) => {
    const tex = trackTex(createChatChipTexture({ ...c, variant: 'human' }));
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.54, 0.135),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
    );
    mesh.position.set(...c.pos);
    mesh.rotation.y = c.rot;
    mesh.userData = { baseY: c.pos[1], phase: idx * 1.9 };
    humanGroup.add(mesh);
    return mesh;
  });

  // =========================================================
  // 3. STAGE B: UNMANNED AI LIVE STUDIO
  // =========================================================
  const unmannedGroup = new THREE.Group();
  unmannedGroup.position.copy(stagePos);
  unmannedGroup.rotation.y = -0.24;
  root.add(unmannedGroup);

  const techDesk = new THREE.Mesh(
    new THREE.BoxGeometry(2.02, 0.045, 0.84),
    new THREE.MeshStandardMaterial({
      color: '#09182d',
      roughness: 0.24,
      metalness: 0.82,
      transparent: true,
    })
  );
  techDesk.position.set(0, 0.76, 0.16);
  unmannedGroup.add(techDesk);

  const deskRim = new THREE.Mesh(
    new THREE.BoxGeometry(2.04, 0.012, 0.86),
    new THREE.MeshBasicMaterial({ color: '#38bdf8', transparent: true })
  );
  deskRim.position.set(0, 0.755, 0.16);
  unmannedGroup.add(deskRim);

  const techBase = new THREE.Mesh(
    new THREE.CylinderGeometry(0.3, 0.44, 0.74, 24),
    new THREE.MeshStandardMaterial({ color: '#0b1628', roughness: 0.35, metalness: 0.8, transparent: true })
  );
  techBase.position.set(0, 0.37, 0.16);
  unmannedGroup.add(techBase);

  // Empty Ergonomic Studio Chair
  const emptyChair = new THREE.Group();
  emptyChair.position.set(-0.56, 0, -0.44);
  emptyChair.rotation.y = 0.56;
  unmannedGroup.add(emptyChair);

  const chairMetalMat = new THREE.MeshStandardMaterial({
    color: '#94a3b8',
    metalness: 0.85,
    roughness: 0.25,
    transparent: true,
  });
  const chairFabricMat = new THREE.MeshStandardMaterial({
    color: '#334155',
    roughness: 0.72,
    emissive: '#0f172a',
    emissiveIntensity: 0.45,
    transparent: true,
  });

  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.024, 0.28), chairMetalMat.clone());
    leg.position.set(Math.sin(a) * 0.14, 0.04, Math.cos(a) * 0.14);
    leg.rotation.y = a;
    emptyChair.add(leg);
  }
  const gasLift = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.03, 0.36, 14), chairMetalMat.clone());
  gasLift.position.y = 0.22;
  emptyChair.add(gasLift);

  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.075, 0.42), chairFabricMat.clone());
  seat.position.set(0, 0.42, 0);
  emptyChair.add(seat);

  const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.52, 0.05), chairFabricMat.clone());
  backrest.position.set(0, 0.72, -0.18);
  backrest.rotation.x = -0.14;
  emptyChair.add(backrest);

  const headrest = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.11, 0.05), chairFabricMat.clone());
  headrest.position.set(0, 1.05, -0.23);
  emptyChair.add(headrest);

  // Centerpiece Illuminated Product Showcase
  const productStage = new THREE.Group();
  productStage.position.set(-0.04, 0.785, 0.22);
  unmannedGroup.add(productStage);

  const plinthBase = new THREE.Mesh(
    new THREE.CylinderGeometry(0.21, 0.24, 0.035, 32),
    new THREE.MeshStandardMaterial({ color: '#0f172a', metalness: 0.85, roughness: 0.25, transparent: true })
  );
  plinthBase.position.y = 0.018;
  productStage.add(plinthBase);

  const plinthGlowRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.21, 0.008, 12, 48),
    new THREE.MeshBasicMaterial({ color: '#34d399', transparent: true })
  );
  plinthGlowRing.rotation.x = Math.PI / 2;
  plinthGlowRing.position.y = 0.036;
  productStage.add(plinthGlowRing);

  const heroProduct = new THREE.Group();
  heroProduct.position.y = 0.14;
  productStage.add(heroProduct);

  const giftBox = new THREE.Mesh(
    new THREE.BoxGeometry(0.2, 0.11, 0.13),
    new THREE.MeshStandardMaterial({
      color: '#1e3a5f',
      metalness: 0.65,
      roughness: 0.22,
      emissive: '#0c4a6e',
      emissiveIntensity: 0.45,
      transparent: true,
    })
  );
  heroProduct.add(giftBox);

  const goldRibbon = new THREE.Mesh(
    new THREE.BoxGeometry(0.205, 0.02, 0.135),
    new THREE.MeshStandardMaterial({ color: '#34d399', metalness: 0.8, roughness: 0.2, transparent: true })
  );
  heroProduct.add(goldRibbon);

  const penBody = new THREE.Mesh(
    new THREE.CylinderGeometry(0.012, 0.009, 0.22, 16),
    new THREE.MeshStandardMaterial({ color: '#e2e8f0', metalness: 0.92, roughness: 0.15, transparent: true })
  );
  penBody.position.set(0, 0.1, 0);
  penBody.rotation.z = 1.25;
  penBody.rotation.y = 0.4;
  heroProduct.add(penBody);

  const productTag = new THREE.Mesh(
    new THREE.PlaneGeometry(0.4, 0.115),
    new THREE.MeshBasicMaterial({ map: trackTex(createProductTagTexture()), transparent: true, depthWrite: false })
  );
  productTag.position.set(-0.04, 0.35, 0.06);
  productStage.add(productTag);

  // Articulated Boom Mic + 3D Voice Equalizer + Ripples
  const micAssembly = new THREE.Group();
  micAssembly.position.set(-0.34, 0.78, -0.05);
  unmannedGroup.add(micAssembly);

  const boomArm1 = new THREE.Mesh(
    new THREE.CylinderGeometry(0.01, 0.01, 0.38, 10),
    chairMetalMat.clone()
  );
  boomArm1.position.set(-0.1, 0.16, 0.02);
  boomArm1.rotation.z = 0.55;
  micAssembly.add(boomArm1);

  const micCapsuleGroup = new THREE.Group();
  micCapsuleGroup.position.set(-0.22, 0.34, 0.06);
  micAssembly.add(micCapsuleGroup);

  const micBody = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.028, 0.075, 8, 16),
    new THREE.MeshStandardMaterial({ color: '#334155', metalness: 0.85, roughness: 0.25, transparent: true })
  );
  micCapsuleGroup.add(micBody);

  const micGlowRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.032, 0.004, 8, 24),
    new THREE.MeshBasicMaterial({ color: '#38bdf8', transparent: true })
  );
  micGlowRing.rotation.x = Math.PI / 2;
  micCapsuleGroup.add(micGlowRing);

  const eqGroup = new THREE.Group();
  micCapsuleGroup.add(eqGroup);
  const eqCount = 28;
  const eqGeom = new THREE.BoxGeometry(0.008, 0.075, 0.008);
  const eqMat = new THREE.MeshBasicMaterial({ color: '#38bdf8', transparent: true });
  const eqInst = new THREE.InstancedMesh(eqGeom, eqMat, eqCount);
  eqGroup.add(eqInst);
  const eqDummy = new THREE.Object3D();

  const voiceRipples = [0, 1, 2].map((idx) => {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.14, 0.004, 8, 48),
      new THREE.MeshBasicMaterial({ color: '#38bdf8', transparent: true, opacity: 0.7 })
    );
    ring.userData = { phase: idx / 3 };
    micCapsuleGroup.add(ring);
    return ring;
  });

  // Knowledge Base Document Cards
  const kbGroup = new THREE.Group();
  kbGroup.position.set(0.48, 0.8, 0.02);
  unmannedGroup.add(kbGroup);

  const kbConfigs: Array<{ title: string; badge: string; pos: [number, number, number]; rotY: number }> = [
    { title: '商品手册.pdf', badge: 'BM25 已索引', pos: [-0.06, 0.17, -0.06], rotY: -0.22 },
    { title: '话术规则.md', badge: 'CosyVoice 绑定', pos: [0.06, 0.19, 0.02], rotY: -0.26 },
    { title: '售后FAQ.docx', badge: '512 片段就绪', pos: [0.18, 0.16, 0.1], rotY: -0.3 },
  ];

  const kbCards = kbConfigs.map((cfg) => {
    const tex = trackTex(createKnowledgeCardTexture(cfg.title, cfg.badge));
    const card = new THREE.Mesh(
      new THREE.PlaneGeometry(0.22, 0.28),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide })
    );
    card.position.set(...cfg.pos);
    card.rotation.y = cfg.rotY;
    kbGroup.add(card);
    return card;
  });

  // LED Ring Light + Phone Stream Preview
  const ringRig = new THREE.Group();
  ringRig.position.set(0.86, 0.78, 0.22);
  ringRig.rotation.y = -0.52;
  unmannedGroup.add(ringRig);

  const ringStand = new THREE.Mesh(
    new THREE.CylinderGeometry(0.012, 0.015, 0.48, 12),
    chairMetalMat.clone()
  );
  ringStand.position.y = 0.24;
  ringRig.add(ringStand);

  const ledRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.16, 0.015, 12, 40),
    new THREE.MeshBasicMaterial({ color: '#e0f2fe', transparent: true })
  );
  ledRing.position.y = 0.61;
  ringRig.add(ledRing);

  const phoneBody = new THREE.Mesh(
    new THREE.BoxGeometry(0.065, 0.12, 0.012),
    new THREE.MeshBasicMaterial({ color: '#0f172a', transparent: true })
  );
  phoneBody.position.y = 0.61;
  ringRig.add(phoneBody);

  const phoneFace = new THREE.Mesh(
    new THREE.PlaneGeometry(0.056, 0.106),
    new THREE.MeshBasicMaterial({ color: '#38bdf8', transparent: true })
  );
  phoneFace.position.set(0, 0.61, 0.008);
  ringRig.add(phoneFace);

  // Q&A 3D Data Beam Pipeline
  const qChatMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.5, 0.125),
    new THREE.MeshBasicMaterial({
      map: trackTex(
        createChatChipTexture({
          user: '小鹿爱买买',
          msg: '这支笔写字顺滑不断墨吗？',
          tag: '实时读评',
          variant: 'digital',
        })
      ),
      transparent: true,
      depthWrite: false,
    })
  );
  qChatMesh.position.set(0.36, 1.56, 0.1);
  qChatMesh.rotation.y = -0.1;
  unmannedGroup.add(qChatMesh);

  const aChatMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.5, 0.125),
    new THREE.MeshBasicMaterial({
      map: trackTex(
        createChatChipTexture({
          user: 'AI 语音自动回复',
          msg: '小鹿宝贝，采用速干墨水不断墨~',
          tag: 'CosyVoice',
          variant: 'digital',
        })
      ),
      transparent: true,
      depthWrite: false,
    })
  );
  aChatMesh.position.set(-0.56, 1.54, 0.12);
  aChatMesh.rotation.y = 0.12;
  unmannedGroup.add(aChatMesh);

  const qPt = new THREE.Vector3(0.36, 1.48, 0.1);
  const kbPt = new THREE.Vector3(0.5, 1.06, 0.04);
  const micPt = new THREE.Vector3(-0.56, 1.12, 0.01);

  const curve1 = new THREE.QuadraticBezierCurve3(qPt, new THREE.Vector3(0.62, 1.24, 0.18), kbPt);
  const curve2 = new THREE.QuadraticBezierCurve3(kbPt, new THREE.Vector3(0.0, 1.32, 0.16), micPt);

  const tube1 = new THREE.Mesh(
    new THREE.TubeGeometry(curve1, 28, 0.005, 8, false),
    new THREE.MeshBasicMaterial({ color: '#38bdf8', transparent: true, opacity: 0.42 })
  );
  unmannedGroup.add(tube1);

  const tube2 = new THREE.Mesh(
    new THREE.TubeGeometry(curve2, 36, 0.005, 8, false),
    new THREE.MeshBasicMaterial({ color: '#34d399', transparent: true, opacity: 0.45 })
  );
  unmannedGroup.add(tube2);

  const orb1 = new THREE.Mesh(
    new THREE.SphereGeometry(0.022, 12, 12),
    new THREE.MeshBasicMaterial({ color: '#7dd3fc', transparent: true })
  );
  unmannedGroup.add(orb1);

  const orb2 = new THREE.Mesh(
    new THREE.SphereGeometry(0.024, 12, 12),
    new THREE.MeshBasicMaterial({ color: '#6ee7b7', transparent: true })
  );
  unmannedGroup.add(orb2);

  // =========================================================
  // 4. TRANSITION PARTICLE CLOUD & SCAN BEAM
  // =========================================================
  const particleCount = 1800;
  const pPos = new Float32Array(particleCount * 3);
  const pSeed = new Float32Array(particleCount * 3);
  for (let i = 0; i < particleCount; i++) {
    const theta = Math.random() * Math.PI * 2;
    const rad = 0.15 + Math.random() * 0.78;
    const y = 0.35 + Math.random() * 1.45;
    pPos[i * 3] = Math.cos(theta) * rad;
    pPos[i * 3 + 1] = y;
    pPos[i * 3 + 2] = Math.sin(theta) * rad * 0.6;
    pSeed[i * 3] = theta;
    pSeed[i * 3 + 1] = rad;
    pSeed[i * 3 + 2] = y;
  }
  const pGeom = new THREE.BufferGeometry();
  pGeom.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  const pMat = new THREE.PointsMaterial({
    color: '#38bdf8',
    map: trackTex(createSoftParticleTexture()),
    size: 0.032,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const morphParticles = new THREE.Points(pGeom, pMat);
  morphParticles.position.copy(stagePos);
  root.add(morphParticles);

  const scanBeamMat = new THREE.MeshBasicMaterial({
    color: '#38bdf8',
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
  });
  const scanBeam = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.012, 12, 64), scanBeamMat);
  scanBeam.position.set(stagePos.x, 1.05, stagePos.z);
  scanBeam.rotation.y = Math.PI / 2;
  root.add(scanBeam);

  // =========================================================
  // 5. DUAL LIGHTING RIG
  // =========================================================
  const hemi = new THREE.HemisphereLight('#ffffff', '#0b1020', 0.6);
  root.add(hemi);

  const keyLight = new THREE.DirectionalLight('#ff9a5a', 1.65);
  keyLight.position.set(2.8, 3.2, 2.5);
  root.add(keyLight);

  const rimLight = new THREE.PointLight('#ff4500', 4.4, 6.0, 1.6);
  rimLight.position.set(0.2, 2.0, 1.2);
  root.add(rimLight);

  const fillLight = new THREE.PointLight('#facc15', 2.6, 5.5, 1.6);
  fillLight.position.set(1.8, 1.6, 1.2);
  root.add(fillLight);

  const warmColorA = new THREE.Color('#ff7b3b');
  const coolColorA = new THREE.Color('#38bdf8');
  const warmColorB = new THREE.Color('#ff4500');
  const coolColorB = new THREE.Color('#34d399');
  const warmBg = new THREE.Color('#160808');
  const coolBg = new THREE.Color('#030b18');

  let lastScreenUpdate = -1;

  function update(elapsed: number, progress: number) {
    const p = THREE.MathUtils.clamp(progress, 0, 1);

    floorMat.uniforms.uTime.value = elapsed;
    floorMat.uniforms.uProgress.value = p;

    if (elapsed - lastScreenUpdate > 0.045) {
      lastScreenUpdate = elapsed;
      screenCtrl.update(elapsed, p);
    }

    const bgCol = warmBg.clone().lerp(coolBg, THREE.MathUtils.smoothstep(p, 0.1, 0.9));
    scene.background = bgCol;
    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.color.copy(bgCol);
    }

    keyLight.color.copy(warmColorA).lerp(coolColorA, p);
    rimLight.color.copy(warmColorB).lerp(coolColorB, p);
    fillLight.color.copy(warmColorA).lerp(coolColorA, p);

    const humanOpacity = 1 - THREE.MathUtils.smoothstep(p, 0.18, 0.68);
    const unmannedOpacity = THREE.MathUtils.smoothstep(p, 0.32, 0.82);

    setGroupOpacity(humanGroup, humanOpacity);
    setGroupOpacity(unmannedGroup, unmannedOpacity);

    humanGroup.position.x = stagePos.x - p * 0.25;
    unmannedGroup.position.x = stagePos.x + (1 - p) * 0.25;

    if (humanGroup.visible) {
      humanBody.position.y = Math.abs(Math.sin(elapsed * 3.8)) * 0.012;
      humanBody.rotation.z = Math.sin(elapsed * 1.9) * 0.022;
      humanHead.rotation.y = 0.12 + Math.sin(elapsed * 2.1) * 0.07;
      humanHead.rotation.x = Math.sin(elapsed * 3.8) * 0.032;
      leftArmGroup.rotation.x = Math.sin(elapsed * 3.6) * 0.045;
      rightArmGroup.rotation.x = -Math.sin(elapsed * 4.2) * 0.065;
      rightArmGroup.rotation.z = Math.cos(elapsed * 3.0) * 0.035;

      humanChats.forEach((m) => {
        m.position.y = m.userData.baseY + Math.sin(elapsed * 2.4 + m.userData.phase) * 0.035;
      });
    }

    if (unmannedGroup.visible) {
      heroProduct.rotation.y = elapsed * 0.65;
      heroProduct.position.y = 0.14 + Math.sin(elapsed * 1.8) * 0.018;
      productTag.position.y = 0.35 + Math.sin(elapsed * 1.8) * 0.014;

      eqGroup.rotation.y = elapsed * 0.45;
      for (let i = 0; i < eqCount; i++) {
        const a = (i / eqCount) * Math.PI * 2;
        const r = 0.11;
        const amp = 0.35 + Math.abs(Math.sin(elapsed * 6.2 + i * 0.42)) * 1.05;
        eqDummy.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
        eqDummy.rotation.set(0, -a, 0);
        eqDummy.scale.set(1, amp, 1);
        eqDummy.updateMatrix();
        eqInst.setMatrixAt(i, eqDummy.matrix);
      }
      eqInst.instanceMatrix.needsUpdate = true;

      voiceRipples.forEach((ring) => {
        const cycle = (elapsed * 0.55 + ring.userData.phase) % 1;
        const s = 0.6 + cycle * 2.4;
        ring.scale.set(s, s, s);
        (ring.material as THREE.MeshBasicMaterial).opacity = (1 - cycle) * 0.65 * unmannedOpacity;
      });

      kbCards.forEach((card, idx) => {
        card.position.y = kbConfigs[idx].pos[1] + Math.sin(elapsed * 1.3 + idx * 1.4) * 0.012;
      });

      qChatMesh.position.y = 1.56 + Math.sin(elapsed * 1.3) * 0.025;
      aChatMesh.position.y = 1.54 + Math.sin(elapsed * 1.3 + 1.8) * 0.025;

      const cyclePos = (elapsed * 0.45) % 1;
      if (cyclePos < 0.45) {
        const t = cyclePos / 0.45;
        orb1.visible = true;
        orb2.visible = false;
        orb1.position.copy(curve1.getPoint(t));
      } else {
        const t = (cyclePos - 0.45) / 0.55;
        orb1.visible = false;
        orb2.visible = true;
        orb2.position.copy(curve2.getPoint(t));
      }
    }

    const transitionBell = Math.sin(p * Math.PI);
    pMat.opacity = Math.pow(transitionBell, 0.75) * 0.92;
    morphParticles.visible = pMat.opacity > 0.02;
    if (morphParticles.visible) {
      const posArr = pGeom.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < particleCount; i++) {
        const theta = pSeed[i * 3] + elapsed * 1.4 + p * 3.5;
        const rad = pSeed[i * 3 + 1] * (0.45 + transitionBell * 0.95);
        const y = pSeed[i * 3 + 2] + Math.sin(elapsed * 2.0 + i * 0.05) * 0.12 * transitionBell;
        posArr.setXYZ(i, Math.cos(theta) * rad, y, Math.sin(theta) * rad * 0.65);
      }
      posArr.needsUpdate = true;
    }

    scanBeamMat.opacity = transitionBell * 0.65;
    scanBeam.visible = scanBeamMat.opacity > 0.02;
    scanBeam.position.x = THREE.MathUtils.lerp(stagePos.x - 0.9, stagePos.x + 0.9, p);
  }

  function dispose() {
    scene.remove(root);
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      if (mesh.material) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        mats.forEach((m) => m.dispose());
      }
    });
    disposableTextures.forEach((t) => t.dispose());
  }

  return { update, dispose };
}
