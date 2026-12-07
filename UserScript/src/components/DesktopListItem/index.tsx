import { FC, Fragment } from "react";
import { SendOutlined, WarningOutlined } from "@ant-design/icons";
import { Button, Flex, Space, Tag } from "antd";
import { IDesktopListItem } from "../../types/ctyun";
import { canKeepalive } from "../../utils/keepalive-task";
import "./index.less";

interface IDesktopListItemProps {
  data: IDesktopListItem;
  loading: boolean;
  onRun: () => void;
}

const DesktopListItem: FC<IDesktopListItemProps> = ({ data, loading, onRun }) => {
  const isExpired = data.isExpired === true;

  return (
    <Fragment>
      <div className="desktop" data-id={data.id}>
        <Flex vertical>
          <Space className="desktop-name">
            <span>{data.objName}</span>
            <Tag color={isExpired ? "error" : data.useStatusColor}>
              {isExpired ? "已过期" : `${data.useStatus}-${data.useStatusText}`}
            </Tag>
          </Space>
          <div className="desktop-code">
            ID: {data.desktopCode}
          </div>
        </Flex>

        {canKeepalive(data) ? (
          <Button
            type="primary"
            icon={<SendOutlined />}
            loading={loading}
            onClick={onRun}
          >
            续命
          </Button>
        ) : (
          <Button disabled type="primary" icon={<WarningOutlined />}>
            当前状态不能续命
          </Button>
        )}
      </div>

    </Fragment>
  );
};

export default DesktopListItem;
