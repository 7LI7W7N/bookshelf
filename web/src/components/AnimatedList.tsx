'use client';

// React Bits AnimatedList, adapted: generic items with a render prop, arrow keys scoped to the focused list
// (the original captured Tab and arrows on window), and size set by the caller.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type UIEvent } from 'react';
import { motion, useInView } from 'motion/react';

function AnimatedItem({ children, index, onMouseEnter, onClick }: {
  children: ReactNode;
  index: number;
  onMouseEnter: () => void;
  onClick: () => void;
}) {
  const ref = useRef<HTMLLIElement>(null);
  const inView = useInView(ref, { amount: 0.3, once: false });
  return (
    <motion.li
      ref={ref}
      data-index={index}
      onMouseEnter={onMouseEnter}
      onClick={onClick}
      initial={{ scale: 0.96, opacity: 0 }}
      animate={inView ? { scale: 1, opacity: 1 } : { scale: 0.96, opacity: 0 }}
      transition={{ duration: 0.2, delay: 0.05 }}
      className="mb-3 cursor-pointer list-none"
    >
      {children}
    </motion.li>
  );
}

type AnimatedListProps<T> = {
  items: T[];
  getKey: (item: T) => string | number;
  renderItem: (item: T, selected: boolean) => ReactNode;
  onItemSelect?: (item: T, index: number) => void;
  label: string;
  showGradients?: boolean;
  className?: string;
};

export default function AnimatedList<T>({
  items,
  getKey,
  renderItem,
  onItemSelect,
  label,
  showGradients = true,
  className = ''
}: AnimatedListProps<T>) {
  const listRef = useRef<HTMLUListElement>(null);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [keyboardNav, setKeyboardNav] = useState(false);
  const [topGradientOpacity, setTopGradientOpacity] = useState(0);
  const [bottomGradientOpacity, setBottomGradientOpacity] = useState(1);

  const handleScroll = (e: UIEvent<HTMLUListElement>) => {
    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
    setTopGradientOpacity(Math.min(scrollTop / 50, 1));
    const bottomDistance = scrollHeight - (scrollTop + clientHeight);
    setBottomGradientOpacity(scrollHeight <= clientHeight ? 0 : Math.min(bottomDistance / 50, 1));
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setKeyboardNav(true);
      setSelectedIndex(prev =>
        e.key === 'ArrowDown' ? Math.min(prev + 1, items.length - 1) : Math.max(prev - 1, 0)
      );
    } else if (e.key === 'Enter') {
      const item = items[selectedIndex];
      if (item !== undefined) {
        e.preventDefault();
        onItemSelect?.(item, selectedIndex);
      }
    }
  };

  useEffect(() => {
    if (!keyboardNav || selectedIndex < 0 || !listRef.current) return;
    const container = listRef.current;
    const selectedItem = container.querySelector<HTMLElement>(`[data-index="${selectedIndex}"]`);
    if (selectedItem) {
      const extraMargin = 50;
      const itemTop = selectedItem.offsetTop;
      const itemBottom = itemTop + selectedItem.offsetHeight;
      if (itemTop < container.scrollTop + extraMargin) {
        container.scrollTo({ top: itemTop - extraMargin, behavior: 'smooth' });
      } else if (itemBottom > container.scrollTop + container.clientHeight - extraMargin) {
        container.scrollTo({ top: itemBottom - container.clientHeight + extraMargin, behavior: 'smooth' });
      }
    }
    setKeyboardNav(false);
  }, [selectedIndex, keyboardNav]);

  return (
    <div className={`relative ${className}`}>
      <ul
        ref={listRef}
        tabIndex={0}
        aria-label={label}
        aria-activedescendant={selectedIndex >= 0 ? `al-${selectedIndex}` : undefined}
        onKeyDown={handleKeyDown}
        onScroll={handleScroll}
        className="h-full overflow-y-auto p-1 outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-lg [scrollbar-width:thin]"
      >
        {items.map((item, index) => (
          <AnimatedItem
            key={getKey(item)}
            index={index}
            onMouseEnter={() => setSelectedIndex(index)}
            onClick={() => {
              setSelectedIndex(index);
              onItemSelect?.(item, index);
            }}
          >
            <div id={`al-${index}`}>{renderItem(item, selectedIndex === index)}</div>
          </AnimatedItem>
        ))}
      </ul>
      {showGradients && (
        <>
          <div
            className="pointer-events-none absolute top-0 left-0 right-0 h-[50px] bg-gradient-to-b from-background to-transparent transition-opacity duration-300 ease"
            style={{ opacity: topGradientOpacity }}
          />
          <div
            className="pointer-events-none absolute bottom-0 left-0 right-0 h-[80px] bg-gradient-to-t from-background to-transparent transition-opacity duration-300 ease"
            style={{ opacity: bottomGradientOpacity }}
          />
        </>
      )}
    </div>
  );
}
