import { connectPostgresDb } from "./db/connect";
import { createControlPlaneWorker, ProjectRoom } from "./worker";

export { ProjectRoom };
export default createControlPlaneWorker(connectPostgresDb);
