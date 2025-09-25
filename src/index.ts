import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import oracledb from "oracledb";
import z from "zod";

// Initialize Oracle Thick mode for older database versions like 11g XE
try {
  oracledb.initOracleClient();
  console.error("Oracle client initialized in Thick mode");
} catch (error) {
  console.error("Failed to initialize Oracle client in Thick mode:", error);
  console.error("Make sure Oracle Instant Client is installed and in PATH");
}

// Oracle connection configuration
const CONNECTION_CONFIG = {
  user: process.env.ORACLE_USER || "hr", // Default user for Oracle XE
  password: process.env.ORACLE_PASSWORD || "hr",
  connectString: process.env.ORACLE_CONNECTION_STRING || "localhost:1521/XE",
};

class OracleMCPServer {
  private server: McpServer;
  private connection: oracledb.Connection | null = null;

  constructor() {
    this.server = new McpServer(
      {
        name: "oracle-mcp-server",
        version: "1.0.0",
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    this.setupToolHandlers();
  }

  private catchError(error: unknown) {
    return {
      content: [
        {
          type: "text",
          text: `Error: ${
            error instanceof Error ? error.message : String(error)
          }`,
        },
      ],
    } as const satisfies CallToolResult;
  }

  private setupToolHandlers() {
    this.server.tool(
      "execute_sql",
      "Execute a SQL query against the Oracle database",
      {
        query: z.string().min(1).describe("The SQL query to execute"),
        params: z
          .array(z.string())
          .optional()
          .describe("Optional parameters for prepared statements"),
      },
      async ({ query, params }) =>
        this.executeSql(query, params).catch(this.catchError)
    );

    this.server.tool(
      "list_tables",
      "List all tables in the current schema",
      async () => this.listTables().catch(this.catchError)
    );

    this.server.tool(
      "test_connection",
      "Test the connection to the Oracle database",
      async () => this.testConnection().catch(this.catchError)
    );
  }

  private async ensureConnection(): Promise<oracledb.Connection> {
    if (!this.connection) {
      try {
        this.connection = await oracledb.getConnection(CONNECTION_CONFIG);
        console.error("Connected to Oracle database");
      } catch (error) {
        console.error("Failed to connect to Oracle:", error);
        throw new Error(
          `Failed to connect to Oracle database: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
    }
    return this.connection;
  }

  private async executeSql(query: string, params: any[] = []) {
    const connection = await this.ensureConnection();

    try {
      const options: oracledb.ExecuteOptions = {
        outFormat: oracledb.OUT_FORMAT_OBJECT,
        autoCommit: true,
      };

      const result = await connection.execute(query, params, options);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                rowsAffected: result.rowsAffected,
                rows: result.rows,
                metadata: result.metaData,
              },
              null,
              2
            ),
          },
        ],
      } as const satisfies CallToolResult;
    } catch (error) {
      throw new Error(
        `SQL execution error: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  private async listTables() {
    const query = `
      SELECT table_name 
      FROM user_tables 
      ORDER BY table_name
    `;

    return await this.executeSql(query);
  }

  private async describeTable(tableName: string) {
    const query = `
      SELECT 
        column_name,
        data_type,
        data_length,
        data_precision,
        data_scale,
        nullable,
        data_default
      FROM user_tab_columns 
      WHERE table_name = UPPER(:tableName)
      ORDER BY column_id
    `;

    return await this.executeSql(query, [tableName]);
  }

  private async testConnection() {
    try {
      const connection = await this.ensureConnection();
      const result = await connection.execute(
        "SELECT 'Connection successful' as status FROM dual"
      );

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                status: "Connected successfully",
                oracleVersion: connection.oracleServerVersion,
                result: result.rows,
              },
              null,
              2
            ),
          },
        ],
      } as const satisfies CallToolResult;
    } catch (error) {
      throw new Error(
        `Connection test failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  async run() {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    console.error("Oracle MCP Server running on stdio");
  }

  async cleanup() {
    if (this.connection) {
      try {
        await this.connection.close();
        console.error("Oracle connection closed");
      } catch (error) {
        console.error("Error closing connection:", error);
      }
    }
  }
}

// Handle graceful shutdown
const server = new OracleMCPServer();

process.on("SIGINT", async () => {
  console.error("Received SIGINT, shutting down gracefully...");
  await server.cleanup();
  process.exit(0);
});

process.on("SIGTERM", async () => {
  console.error("Received SIGTERM, shutting down gracefully...");
  await server.cleanup();
  process.exit(0);
});

// Start the server
server.run().catch(console.error);
