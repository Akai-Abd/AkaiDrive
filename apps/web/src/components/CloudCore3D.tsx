import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import * as THREE from 'three';

export interface CloudNodeInfo {
  id: string;
  label: string;
  status: string;
  utilizationPct: number | null;
}

interface CloudCore3DProps {
  nodes?: CloudNodeInfo[];
  isUploading?: boolean;
  className?: string;
}

function getNodeColor(status: string, utilizationPct: number | null): string {
  if (status === 'auth_expired' || status === 'error') return '#f43f5e';
  if (status === 'disabled' || status === 'disconnected') return '#64748b';
  if (utilizationPct !== null && utilizationPct >= 85) return '#f59e0b';
  return '#22d3ee';
}

function CoreScene({
  nodes,
  isUploading,
}: {
  nodes: CloudNodeInfo[];
  isUploading: boolean;
}) {
  const groupRef = useRef<THREE.Group>(null);
  const innerRef = useRef<THREE.Mesh>(null);
  const ringARef = useRef<THREE.Mesh>(null);
  const ringBRef = useRef<THREE.Mesh>(null);
  const podsRef = useRef<THREE.Group>(null);

  const effectiveNodes = useMemo(
    () =>
      nodes.length > 0
        ? nodes
        : [
            { id: 'demo-1', label: 'Drive A', status: 'connected', utilizationPct: 42 },
            { id: 'demo-2', label: 'Drive B', status: 'connected', utilizationPct: 68 },
            { id: 'demo-3', label: 'Drive C', status: 'connected', utilizationPct: 24 },
          ],
    [nodes],
  );

  const particlePositions = useMemo(() => {
    const count = 90;
    const arr = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const r = 2.6 + ((i * 37) % 100) / 55;
      const theta = (i / count) * Math.PI * 2 * 3.1;
      const phi = Math.acos(1 - (2 * (i + 0.5)) / count);
      arr[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      arr[i * 3 + 1] = r * Math.cos(phi) * 0.7;
      arr[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    return arr;
  }, []);

  useFrame((state, delta) => {
    if (document.hidden) return;
    const speed = isUploading ? 2.1 : 1;
    const t = state.clock.getElapsedTime();

    if (groupRef.current) {
      const targetX = state.pointer.y * 0.25;
      const targetY = state.pointer.x * 0.35;
      groupRef.current.rotation.x = THREE.MathUtils.lerp(groupRef.current.rotation.x, targetX, 0.05);
      groupRef.current.rotation.y = THREE.MathUtils.lerp(groupRef.current.rotation.y, targetY, 0.05);
    }
    if (innerRef.current) {
      innerRef.current.rotation.y += delta * 0.55 * speed;
      innerRef.current.rotation.x += delta * 0.25 * speed;
      const pulse = isUploading ? 1 + Math.sin(t * 6) * 0.06 : 1 + Math.sin(t * 2) * 0.025;
      innerRef.current.scale.setScalar(pulse);
    }
    if (ringARef.current) {
      ringARef.current.rotation.z += delta * 0.35 * speed;
    }
    if (ringBRef.current) {
      ringBRef.current.rotation.z -= delta * 0.28 * speed;
    }
    if (podsRef.current) {
      podsRef.current.rotation.y += delta * 0.32 * speed;
    }
  });

  return (
    <group ref={groupRef}>
      <ambientLight intensity={0.75} />
      <pointLight position={[5, 5, 5]} intensity={2.2} color="#818cf8" />
      <pointLight position={[-5, -3, 3]} intensity={1.6} color="#22d3ee" />

      {/* Central AkaiDrive Glass Core */}
      <mesh ref={innerRef}>
        <icosahedronGeometry args={[1.05, 1]} />
        <meshStandardMaterial
          color={isUploading ? '#38bdf8' : '#6366f1'}
          emissive={isUploading ? '#0ea5e9' : '#4338ca'}
          emissiveIntensity={isUploading ? 0.9 : 0.45}
          wireframe
        />
      </mesh>

      <mesh>
        <octahedronGeometry args={[0.62, 0]} />
        <meshStandardMaterial
          color="#a5b4fc"
          emissive="#6366f1"
          emissiveIntensity={0.65}
          roughness={0.2}
          metalness={0.65}
        />
      </mesh>

      {/* Orbital Data Rings */}
      <mesh ref={ringARef} rotation={[1.15, 0.35, 0]}>
        <torusGeometry args={[1.85, 0.02, 12, 96]} />
        <meshBasicMaterial color="#6366f1" transparent opacity={0.5} />
      </mesh>
      <mesh ref={ringBRef} rotation={[-0.95, -0.45, 0.3]}>
        <torusGeometry args={[2.15, 0.016, 12, 96]} />
        <meshBasicMaterial color="#22d3ee" transparent opacity={0.4} />
      </mesh>

      {/* Orbiting Google Drive Account Pods */}
      <group ref={podsRef}>
        {effectiveNodes.map((node, idx) => {
          const angle = (idx / effectiveNodes.length) * Math.PI * 2;
          const radius = 2.05;
          const x = Math.cos(angle) * radius;
          const z = Math.sin(angle) * radius;
          const y = Math.sin(angle * 2) * 0.45;
          const color = getNodeColor(node.status, node.utilizationPct);
          return (
            <group key={node.id} position={[x, y, z]}>
              <mesh>
                <dodecahedronGeometry args={[0.24, 0]} />
                <meshStandardMaterial
                  color={color}
                  emissive={color}
                  emissiveIntensity={0.65}
                  roughness={0.25}
                  metalness={0.5}
                />
              </mesh>
            </group>
          );
        })}
      </group>

      {/* Ambient Starlight Particles */}
      <points>
        <bufferGeometry>
          <bufferAttribute
            attach="attributes-position"
            count={particlePositions.length / 3}
            array={particlePositions}
            itemSize={3}
          />
        </bufferGeometry>
        <pointsMaterial size={0.045} color="#a5b4fc" transparent opacity={0.65} sizeAttenuation />
      </points>
    </group>
  );
}

export default function CloudCore3D({
  nodes = [],
  isUploading = false,
  className = '',
}: CloudCore3DProps) {
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  if (reducedMotion) {
    return (
      <div
        className={`relative flex items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500/20 via-cyan-500/10 to-purple-500/20 ${className}`}
      >
        <div className="w-24 h-24 rounded-full bg-indigo-500/30 blur-xl animate-pulse" />
      </div>
    );
  }

  return (
    <div className={`relative ${className}`}>
      <Canvas
        dpr={[1, 1.5]}
        camera={{ position: [0, 0.4, 5.2], fov: 42 }}
        gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      >
        <CoreScene nodes={nodes} isUploading={isUploading} />
      </Canvas>
    </div>
  );
}
