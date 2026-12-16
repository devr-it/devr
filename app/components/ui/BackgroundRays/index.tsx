import styles from './styles.module.scss';

/** How many glow blobs the stylesheet defines (`.ray1` … `.ray8`). */
const RAY_COUNT = 8;

/**
 * Decorative glow behind full-page screens such as the starter and git import
 * pages. Fixed to the viewport, ignores the pointer, hidden from assistive tech.
 */
export default function BackgroundRays() {
  return (
    <div className={styles.field} aria-hidden="true">
      {Array.from({ length: RAY_COUNT }, (_, index) => (
        <div key={index} className={`${styles.ray} ${styles[`ray${index + 1}`]}`} />
      ))}
    </div>
  );
}
