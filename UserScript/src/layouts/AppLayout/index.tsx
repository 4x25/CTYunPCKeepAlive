import { FC, Fragment, ReactNode } from "react";

const AppLayout: FC<{ children?: ReactNode }> = ({ children }) => {
  return <Fragment>{children}</Fragment>;
};

export default AppLayout;