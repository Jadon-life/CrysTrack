import Image from 'next/image';

export function AuthBrand() {
  return (
    <div className="auth-brand" aria-label="CrysTrack">
      <span className="auth-brand__mark">
        <Image
          src="/arctic/ct-emblem.webp"
          alt="CrysTrack emblem"
          width={58}
          height={50}
          priority
          unoptimized
        />
      </span>
      <span className="auth-brand__wordmark">CrysTrack</span>
      <span className="auth-brand__tagline">Today, as it is.</span>
    </div>
  );
}
