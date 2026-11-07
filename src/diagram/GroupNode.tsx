import { NodeResizer, type NodeProps } from "@xyflow/react";
import { memo } from "react";
import type { GroupNode as GroupNodeType } from "./flow";
import { GROUP_LABEL } from "./types";

export const GROUP_MIN = { width: 160, height: 100 };

/** A service or subsystem outline: a solid panel drawn behind the boxes it surrounds. */
export const GroupNode = memo(function GroupNode({ data, selected }: NodeProps<GroupNodeType>) {
  return (
    <>
      <NodeResizer
        isVisible={selected}
        minWidth={GROUP_MIN.width}
        minHeight={GROUP_MIN.height}
        lineClassName="group-resize-line"
        handleClassName="group-resize-handle"
      />
      <div className={`group-box${selected ? " is-selected" : ""}`}>
        <span className="group-label">{data.label || GROUP_LABEL}</span>
        {data.note && <span className="group-note">{data.note}</span>}
      </div>
    </>
  );
});
